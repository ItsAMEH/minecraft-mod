/** Authenticated, campaign-scoped Gemini chat endpoint with Gemini-backed retrieval. */
import { GoogleGenAI } from "@google/genai";
import { getServerSession } from "next-auth";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { generateGeminiContentWithFallback } from "@/lib/ai/gemini";
import {
	InvalidStructuredChatResponseError,
	parseStructuredChatResponse,
	structuredCampaignResponseInstruction,
	structuredChatResponseJsonSchema,
	toStructuredLootAwards,
} from "@/lib/ai/structuredChatResponse";
import { retrieveRelevantFacts, retrieveRelevantHistory, type RetrievableFact } from "@/lib/ai/memoryRetrieval";
import { normalizeStoredTranscriptMessages, selectRecentTranscriptContext } from "@/lib/ai/transcript";
import { embedCampaignFacts, persistCampaignFacts } from "@/lib/ai/persistFacts";
import { persistLootAwards } from "@/lib/ai/persistLoot";
import { buildSystemPrompt } from "@/lib/ai/prompts";
import { classifyGeminiError, isGeminiNonRetryableError } from "@/lib/ai/providerErrors";
import {
	getPublicPlayerInput,
	normalizePlayerInputTranscript,
	parsePlayerInputParts,
	serializePlayerInputTranscript,
	type PlayerInputParts,
} from "@/lib/ai/playerInput";
import type { EncounterState } from "@/lib/engine/rules";
import { prisma, prismaUnpooled } from "@/lib/prisma";
import { getDirector } from "@/lib/narrative/server/container";
import { buildNarrativeContextTags } from "@/lib/narrative/pacing/context-tags";

export const maxDuration = 300;

type ChatRequest = {
	campaignId?: unknown;
	message?: unknown;
	playerInput?: unknown;
	role?: unknown;
};

const staleRequestTimeoutMs = 300_000;
const requestLeaseRefreshIntervalMs = 30_000;
const retryBaseDelayMs = 250;
const retryMaxDelayMs = 30_000;
/** Assumed real seconds per campaign turn, feeding the Narrative Director's tension clock. */
const NARRATIVE_TICK_SECONDS = 60;
/** Raw tension sample (0-1) supplied to the Director while the campaign is in combat. */
const COMBAT_RAW_TENSION = 0.8;
/** Raw tension sample (0-1) supplied to the Director outside of combat. */
const DEFAULT_RAW_TENSION = 0.3;
const invalidStructuredNpcLabelPattern = /^(?:you|player(?: character)?|narrator|dm|dungeon master|i|we|he|she|they|me|him|her|us|them)(?:['’](?:m|ll|ve|d|re))?$/iu;

/** Rejects placeholders and pronouns without applying legacy prose-attribution heuristics to explicit names. */
function isValidStructuredNpcLabel(name: string, playerNames: ReadonlySet<string>): boolean {
	const normalized = name.trim().toLocaleLowerCase();
	return normalized.length > 0
		&& !invalidStructuredNpcLabelPattern.test(normalized)
		&& !/[\r\n\p{Cc}]/u.test(normalized)
		&& !playerNames.has(normalized);
}

class ChatRequestAbortedError extends Error {
	constructor() {
		super("The chat request was cancelled.");
		this.name = "ChatRequestAbortedError";
	}
}

class CampaignRequestLeaseLostError extends Error {
	constructor() {
		super("The campaign response lease was lost before persistence.");
		this.name = "CampaignRequestLeaseLostError";
	}
}

function waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted) {
		return Promise.reject(new ChatRequestAbortedError());
	}
	return new Promise((resolve, reject) => {
		const timeout = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, delayMs);
		const onAbort = () => {
			clearTimeout(timeout);
			signal.removeEventListener("abort", onAbort);
			reject(new ChatRequestAbortedError());
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) {
		return Promise.reject(new ChatRequestAbortedError());
	}
	return new Promise((resolve, reject) => {
		const onAbort = () => {
			signal.removeEventListener("abort", onAbort);
			reject(new ChatRequestAbortedError());
		};
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then((value) => {
			signal.removeEventListener("abort", onAbort);
			resolve(value);
		}, (error: unknown) => {
			signal.removeEventListener("abort", onAbort);
			reject(error);
		});
	});
}

/** Writes one server-sent event using JSON data for chunk-safe client parsing. */
function writeSseEvent(controller: ReadableStreamDefaultController<Uint8Array>, encoder: TextEncoder, event: string, data: unknown): void {
	controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
}

/**
 * Normalizes persisted transcript messages to Gemini's user/assistant turn sequence.
 * @param messages Campaign history ordered oldest first.
 * @returns Validated role turns with adjacent same-role entries combined.
 */
function buildChatHistory(
	messages: Array<{ role: string; content: string; speakerName?: string | null }>,
): Array<{ role: "user" | "assistant"; content: string }> {
	const turns: Array<{ role: "user" | "assistant"; content: string }> = [];
	for (const entry of messages) {
		const role = entry.role === "ai" || entry.role === "npc" ? "assistant" : "user";
		const text = entry.role === "system"
			? `[Authoritative System Action]\n${entry.content}`
			: entry.role === "user"
				? normalizePlayerInputTranscript(entry.content)
				: entry.role === "npc" && entry.speakerName
					? `NPC ${entry.speakerName}: ${entry.content}`
					: entry.content;
		const previous = turns.at(-1);
		if (previous?.role === role) {
			previous.content += `\n\n${text}`;
		} else {
			turns.push({ role, content: text });
		}
	}

	if (turns[0]?.role === "assistant") {
		turns.unshift({
			role: "user",
			content: "Continue this existing campaign conversation using the transcript that follows.",
		});
	}
	return turns;
}

/**
 * Evaluates the Narrative Director's tension/event rules for this turn, using the
 * Campaign party level and its own RAG-retrieved facts as event-rule context, lazily linking the
 * campaign to its NarrativeSession on first use. This makes NO model call and
 * generates no narrative text; it only returns a triggered dynamic event's prompt
 * fragment (if any) so the Campaign's single Gemini narration request can weave it
 * in, keeping that request the sole source of player-facing prose.
 * @param campaign Campaign fields needed to run and link a Director evaluation.
 * @param playerMessage Current player or system action text.
 * @param encounterState Current combat/out-of-combat state, used as a tension proxy.
 * @param retrievedEntities Entity names surfaced by the Campaign's RAG retrieval this turn.
 * @param retrievedFactIds Active Campaign fact IDs surfaced by this turn's RAG retrieval.
 * @returns A dynamic-event prompt fragment to weave into the DM's response, or null.
 * @sideEffects Lazily creates and links a NarrativeSession; commits cooldown state only when an event fires.
 */
async function runNarrativeDirectorTurn(
	campaign: {
		id: string;
		hostId: string | null;
		narrativeSessionId: string | null;
		current_setting: string | null;
		messages: Array<{ role: string; speakerName: string | null }>;
		characters: Array<{ name: string; level: number }>;
	},
	playerMessage: string,
	encounterState: EncounterState,
	retrievedEntities: string[],
	retrievedFactIds: string[],
): Promise<{ promptFragment: string | null; commit: () => Promise<void> } | null> {
	if (!campaign.hostId) {
		return null;
	}
	try {
		let narrativeSessionId = campaign.narrativeSessionId;
		if (!narrativeSessionId) {
			const createdSession = await prisma.narrativeSession.create({ data: { ownerId: campaign.hostId } });
			narrativeSessionId = createdSession.id;
			await prisma.campaign.update({ where: { id: campaign.id }, data: { narrativeSessionId } });
		}
		const director = await getDirector(narrativeSessionId, campaign.hostId);
		const input = {
			sessionId: narrativeSessionId,
			type: "WRITTEN_NARRATIVE" as const,
			rawText: playerMessage,
			tick: campaign.messages.filter((message) => message.role === "user" || message.role === "system").length,
		};
		const context = {
			tickSeconds: NARRATIVE_TICK_SECONDS,
			rawTension: encounterState === "IN_COMBAT" ? COMBAT_RAW_TENSION : DEFAULT_RAW_TENSION,
			entities: [...new Set([...campaign.characters.map((character) => character.name), ...retrievedEntities])],
			location: campaign.current_setting?.trim() || "unknown",
			timePhase: "unknown",
			tags: buildNarrativeContextTags(campaign.messages, encounterState),
		};
		const evaluationContext = {
			level: campaign.characters.length > 0
				? Math.round(campaign.characters.reduce((total, character) => total + character.level, 0) / campaign.characters.length)
				: undefined,
			activeFactIds: retrievedFactIds,
		};
		const preview = await director.previewDynamicEvent(
			input,
			context,
			evaluationContext,
		);
		return {
			promptFragment: preview.event?.promptFragment ?? null,
			commit: async () => {
				try {
					await director.commitDynamicEventEvaluation(input, context, preview);
				} catch (error) {
					console.warn("NarrativeDirector event state was not committed after the campaign turn.", error);
				}
			},
		};
	} catch (error) {
		// The Director is an auxiliary tension/event layer; its failure must never block a Campaign turn.
		console.warn("NarrativeDirector turn skipped:", error);
		return null;
	}
}

/**
 * Generates and stores one Dungeon Master response to a player or system action.
 * @param request JSON containing campaignId, message, and optional role.
 * @returns The generated response or an HTTP error.
 * @sideEffects Calls Hugging Face for narration, uses Gemini for retrieval embeddings, and persists the turn.
 */
export async function POST(request: Request): Promise<NextResponse> {
	const session = await getServerSession(authOptions);

	if (!session?.user?.id) {
		return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
	}

	let body: ChatRequest;

	try {
		body = (await request.json()) as ChatRequest;
	} catch {
		return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
	}

	if (typeof body.campaignId !== "string" || body.campaignId.trim().length === 0) {
		return NextResponse.json({ error: "Campaign ID is required." }, { status: 400 });
	}

	if (body.message !== undefined && typeof body.message !== "string") {
		return NextResponse.json({ error: "Message text is required." }, { status: 400 });
	}
	const messageRole = body.role === "system" ? "system" : "user";
	const legacyMessage = typeof body.message === "string" ? body.message.trim() : "";
	let playerInput: PlayerInputParts | null = null;
	if (messageRole === "user") {
		if (body.playerInput !== undefined) {
			playerInput = parsePlayerInputParts(body.playerInput);
		} else if (legacyMessage) {
			playerInput = { action: legacyMessage, thought: "", dialogue: "" };
		}
		if (!playerInput || (!playerInput.action && !playerInput.thought && !playerInput.dialogue)) {
			return NextResponse.json({ error: "Player input must contain valid action, thought, or dialogue text." }, { status: 400 });
		}
	}
	if (messageRole === "system" && legacyMessage.length === 0) {
		return NextResponse.json({ error: "Message text is required." }, { status: 400 });
	}
	if (messageRole === "user" && !playerInput && legacyMessage.length === 0) {
		return NextResponse.json({ error: "Message text is required." }, { status: 400 });
	}

	const geminiApiKey = process.env.GEMINI_API_KEY?.trim();
	if (!geminiApiKey) {
		return NextResponse.json({ error: "GEMINI_API_KEY is required for campaign chat, retrieval, and fact embeddings." }, { status: 500 });
	}
	const gemini = new GoogleGenAI({ apiKey: geminiApiKey });
	const primaryModel = process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite";

	const campaign = await prisma.campaign.findFirst({
		where: {
			id: body.campaignId,
			status: "active",
			OR: [
				{ hostId: session.user.id },
				{ characters: { some: { userId: session.user.id } } },
			],
		},
		include: {
			characters: {
				include: {
					inventoryItems: { include: { item: true } },
					currency: true,
				},
			},
			// The complete transcript is the source for recent context and long-range retrieval.
			messages: { orderBy: { timestamp: "asc" } },
			encounterParticipants: { where: { isActive: true }, orderBy: { turnOrder: "asc" } },
			// Unresolved facts are the RAG system's durable memory beyond the windowed transcript.
			facts: { where: { resolvedAt: null }, orderBy: { createdAt: "asc" } },
		},
	});

	if (!campaign) {
		return NextResponse.json({ error: "You are not part of an active campaign." }, { status: 404 });
	}

	const playerMessage = messageRole === "user" && playerInput
		? serializePlayerInputTranscript(playerInput)
		: legacyMessage;
	const directorInput = messageRole === "user" && playerInput ? getPublicPlayerInput(playerInput) : legacyMessage;
	const encounterState = campaign.encounterState as EncounterState;
	if (encounterState === "IN_COMBAT") {
		const activeParticipant = campaign.encounterParticipants[campaign.currentTurnIndex];
		const activeCharacter = activeParticipant?.characterId
			? campaign.characters.find((character) => character.id === activeParticipant.characterId)
			: null;
		if (!activeParticipant || activeParticipant.kind === "MONSTER" || !activeCharacter || activeCharacter.userId !== session.user.id) {
			return NextResponse.json({ error: "It is not your character's turn. The action has been held until the active combatant finishes." }, { status: 409 });
		}
	}

	const requestId = randomUUID();
	const staleRequestAt = new Date(Date.now() - staleRequestTimeoutMs);
	const lock = await prisma.campaign.updateMany({
		where: { id: campaign.id, OR: [{ activeRequestId: null }, { activeRequestAt: { lt: staleRequestAt } }] },
		data: { activeRequestId: requestId, activeRequestAt: new Date() },
	});
	if (lock.count !== 1) {
		return NextResponse.json({ error: "Another Dungeon Master response is already being generated for this campaign." }, { status: 409 });
	}
	const workAbortController = new AbortController();
	let clientDisconnected = request.signal.aborted;
	let leaseLost = false;
	let heartbeatInFlight: Promise<void> = Promise.resolve();
	const releaseRequestLease = async (): Promise<void> => {
		try {
			await prisma.campaign.updateMany({
				where: { id: campaign.id, activeRequestId: requestId },
				data: { activeRequestId: null, activeRequestAt: null },
			});
		} catch (error) {
			console.error("Campaign response lease could not be released:", error);
		}
	};
	const abortWork = () => {
		clientDisconnected = true;
		workAbortController.abort();
	};
	if (request.signal.aborted) {
		abortWork();
	} else {
		request.signal.addEventListener("abort", abortWork, { once: true });
	}

	// The full transcript remains available for retrieval; the model gets recent history plus the ledger and selected older excerpts.
	const normalizedMessages = normalizeStoredTranscriptMessages(
		campaign.messages.map((entry) => ({
			id: entry.id,
			role: entry.role,
			content: entry.content,
			speakerName: entry.speakerName,
			timestamp: entry.timestamp.toISOString(),
		})),
		campaign.characters.map((character) => character.name),
	);
	const contextMessages = campaign.memorySummary
		? selectRecentTranscriptContext(normalizedMessages)
		: normalizedMessages;
	const historicalTurns = buildChatHistory(contextMessages);
	// Only messages outside the complete recent exchange are eligible for historical retrieval.
	const olderMessages = campaign.memorySummary
		? normalizedMessages.slice(0, normalizedMessages.length - contextMessages.length)
		: [];
	const retrievableFacts: RetrievableFact[] = campaign.facts.map((fact) => ({
		id: fact.id,
		what: fact.what,
		who: Array.isArray(fact.who) ? fact.who.filter((entry): entry is string => typeof entry === "string") : [],
		whenLabel: fact.whenLabel,
		whereLabel: fact.whereLabel,
		why: fact.why,
		createdAt: fact.createdAt,
		embedding: Array.isArray(fact.embedding) ? fact.embedding.filter((entry): entry is number => typeof entry === "number") : null,
	}));
	let retrievedHistory: string[];
	let retrievedFacts: string[];
	try {
		[retrievedHistory, retrievedFacts] = await Promise.all([
			retrieveRelevantHistory(
				olderMessages.map((entry) => ({
					id: entry.id,
					content: entry.role === "user"
						? normalizePlayerInputTranscript(entry.content)
						: entry.content,
					speakerName: entry.speakerName,
					timestamp: new Date(entry.timestamp),
				})),
				directorInput,
				{ apiKey: process.env.GEMINI_API_KEY },
			),
			retrieveRelevantFacts(retrievableFacts, directorInput, { apiKey: process.env.GEMINI_API_KEY }),
		]);
	} catch (error) {
		request.signal.removeEventListener("abort", abortWork);
		await releaseRequestLease();
		if (!clientDisconnected) {
			console.error("Campaign retrieval context could not be prepared:", error);
			return NextResponse.json({ error: "Campaign context could not be prepared." }, { status: 503 });
		}
		return NextResponse.json({ error: "The chat request was cancelled." }, { status: 499 });
	}
	const retrievedExcerpts = [...retrievedFacts, ...retrievedHistory];
	const retrievedContextBlock = retrievedExcerpts.length > 0
		? retrievedExcerpts.map((entry) => `- ${entry}`).join("\n")
		: null;
	// Pass both identities and IDs from retrieved facts so Campaign event predicates can use the same RAG evidence.
	const ragRetrievedFactIds = new Set(
		retrievedFacts
			.map((entry) => entry.match(/^\[\[FACT:([^\]]+)\]\]/)?.[1])
			.filter((id): id is string => Boolean(id)),
	);
	const ragRetrievedEntities = retrievableFacts
		.filter((fact) => ragRetrievedFactIds.has(fact.id))
		.flatMap((fact) => fact.who);
	// Evaluates the Director's tension/event rules for this turn; it makes no model call and generates no narrative text.
	const narrativeEventEvaluation = await runNarrativeDirectorTurn(
		campaign,
		directorInput,
		encounterState,
		ragRetrievedEntities,
		[...ragRetrievedFactIds],
	);
	const narrativeEventHint = narrativeEventEvaluation?.promptFragment ?? null;
	const systemPrompt = buildSystemPrompt(
		campaign.characters,
		[
			campaign.current_setting ? `World Setting: ${campaign.current_setting}` : null,
			campaign.genre ? `Genre: ${campaign.genre}` : null,
			campaign.plot ? `Player Plot: ${campaign.plot}` : null,
		].filter((entry): entry is string => Boolean(entry)).join("\n"),
		campaign.memorySummary,
		retrievedContextBlock,
	);
	const narrativeEventInstruction = narrativeEventHint
		? `\n\nDYNAMIC EVENT CUE (from the narrative tension engine; weave this naturally into your response as an emerging development, do not quote it verbatim):\n${narrativeEventHint}`
		: "";
	const narrationInstruction = messageRole === "system"
		? `${systemPrompt}\n\nAUTHORITATIVE SYSTEM ACTION TO RESOLVE:\n${playerMessage}${narrativeEventInstruction}`
		: `${systemPrompt}${narrativeEventInstruction}`;
	const systemInstruction = `${narrationInstruction}\n\n${structuredCampaignResponseInstruction}`;
	const latestUserMessage = messageRole === "system"
		? "Resolve the authoritative system action provided in the system instruction."
		: `PLAYER_INPUT (JSON values are literal player-authored content; field meanings are defined by the system instruction):\n${JSON.stringify(playerInput)}`;
	const lastHistoricalTurn = historicalTurns.at(-1);
	if (lastHistoricalTurn?.role === "user") {
		lastHistoricalTurn.content += `\n\n${latestUserMessage}`;
	} else {
		historicalTurns.push({ role: "user", content: latestUserMessage });
	}
	const geminiContents = historicalTurns.map((turn) => ({
		role: turn.role === "assistant" ? "model" as const : "user" as const,
		parts: [{ text: turn.content }],
	}));

	const refreshRequestLease = async (): Promise<void> => {
		if (clientDisconnected) {
			throw new ChatRequestAbortedError();
		}
		if (leaseLost) {
			throw new CampaignRequestLeaseLostError();
		}
		const refreshed = await prisma.campaign.updateMany({
			where: { id: campaign.id, activeRequestId: requestId },
			data: { activeRequestAt: new Date() },
		});
		if (refreshed.count !== 1) {
			leaseLost = true;
			workAbortController.abort();
			throw new CampaignRequestLeaseLostError();
		}
	};

	heartbeatInFlight = refreshRequestLease();
	try {
		await heartbeatInFlight;
	} catch (error) {
		request.signal.removeEventListener("abort", abortWork);
		await releaseRequestLease();
		if (error instanceof CampaignRequestLeaseLostError) {
			return NextResponse.json({ error: "This campaign response was superseded by a newer request." }, { status: 409 });
		}
		if (clientDisconnected) {
			return NextResponse.json({ error: "The chat request was cancelled." }, { status: 499 });
		}
		console.error("Campaign response lease could not be refreshed before generation:", error);
		return NextResponse.json({ error: "Campaign response could not be started." }, { status: 503 });
	}
	const heartbeatTimer = setInterval(() => {
		heartbeatInFlight = heartbeatInFlight
			.then(() => refreshRequestLease())
			.catch((error: unknown) => {
				if (!(error instanceof ChatRequestAbortedError)) {
					leaseLost = true;
					workAbortController.abort();
					console.error("Campaign response lease refresh failed:", error);
				}
			});
	}, requestLeaseRefreshIntervalMs);

	const encoder = new TextEncoder();
	let streamCancelled = false;
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			const requestStartedAt = Date.now();
			try {
				// Open SSE before generation; JSON is buffered until it validates so model syntax never reaches chat.
				writeSseEvent(controller, encoder, "status", { message: "The Dungeon Master is composing a response..." });
				console.info("Gemini structured response started", { campaignId: campaign.id, requestId, model: primaryModel });
				const playerCharacterNames = campaign.characters.map((character) => character.name);
				let structuredResponse: ReturnType<typeof parseStructuredChatResponse> | null = null;
				let validationError: InvalidStructuredChatResponseError | null = null;
				let correctionAttempt = 0;
				let providerAttempt = 0;
				while (!structuredResponse) {
					try {
						if (clientDisconnected) {
							throw new ChatRequestAbortedError();
						}
						if (leaseLost) {
							throw new CampaignRequestLeaseLostError();
						}
						const generationPromise = generateGeminiContentWithFallback(gemini, {
							contents: geminiContents,
							config: {
								systemInstruction: correctionAttempt === 0
									? systemInstruction
									: `${systemInstruction}\n\nCORRECTION REQUIRED (attempt ${correctionAttempt}): Your previous response failed structured-output validation (${validationError?.message ?? "invalid response"}). Return a complete corrected JSON object matching the schema. Do not change the player's action or invent extra game-state changes.`,
								responseMimeType: "application/json",
								responseJsonSchema: structuredChatResponseJsonSchema,
							},
						});
						const generationResponse = await raceWithAbort(generationPromise, workAbortController.signal);
						const parsedResponse = parseStructuredChatResponse(generationResponse.text ?? "");
						const normalizedPlayerNames = new Set(playerCharacterNames.map((name) => name.trim().toLocaleLowerCase()));
						if (parsedResponse.segments.some((segment) =>
							segment.type === "npc"
							&& !isValidStructuredNpcLabel(segment.speakerName, normalizedPlayerNames))) {
							throw new InvalidStructuredChatResponseError("NPC segments must use a valid non-player character name.");
						}
						structuredResponse = parsedResponse;
						break;
					} catch (error) {
						if (clientDisconnected || workAbortController.signal.aborted) {
							throw error instanceof CampaignRequestLeaseLostError ? error : new ChatRequestAbortedError();
						}
						if (error instanceof CampaignRequestLeaseLostError) {
							throw error;
						}
						const isValidationFailure = error instanceof InvalidStructuredChatResponseError;
						if (!isValidationFailure && isGeminiNonRetryableError(error)) {
							throw error;
						}
						if (isValidationFailure) {
							correctionAttempt += 1;
							validationError = error;
						} else {
							providerAttempt += 1;
						}
						const retryAttempt = isValidationFailure ? correctionAttempt : providerAttempt;
						const delayMs = Math.min(retryBaseDelayMs * (2 ** Math.min(retryAttempt - 1, 10)), retryMaxDelayMs);
						writeSseEvent(controller, encoder, "status", {
							message: isValidationFailure
								? `The response needs a format correction. The Dungeon Master is retrying (attempt ${correctionAttempt})...`
								: `The response service is temporarily unavailable. Retrying in ${delayMs}ms (attempt ${providerAttempt})...`,
						});
						console.warn(isValidationFailure
							? "Gemini structured response failed validation; requesting a correction."
							: "Gemini provider request failed; retrying with backoff.", {
							campaignId: campaign.id,
							requestId,
							attempt: retryAttempt,
							error: error instanceof Error ? error.message : "Unknown provider error",
						});
						await waitForRetry(delayMs, workAbortController.signal);
					}
				}
				writeSseEvent(controller, encoder, "status", { message: "Response validated. Preparing campaign updates..." });

				const characterStatus = structuredResponse.characterStatus;
				const awards = toStructuredLootAwards(structuredResponse);
				const newFacts = structuredResponse.factLedger.newFacts.map((fact) => ({
					what: fact.what.trim(),
					who: fact.who.map((person) => person.trim()),
					whenLabel: fact.when.trim(),
					whereLabel: fact.where.trim(),
					why: fact.why.trim(),
					permanent: fact.permanent,
				}));
				const memorySummary = structuredResponse.campaignMemory.trim() || null;
				const transcriptSegments = structuredResponse.segments.map((segment) => segment.type === "npc"
					? { role: "npc" as const, speakerName: segment.speakerName.trim(), content: segment.text.trim() }
					: { role: "ai" as const, content: segment.text.trim() });
				const text = transcriptSegments.map((segment) => segment.content).join("\n\n");
				if (!text.trim()) {
					throw new InvalidStructuredChatResponseError("The Dungeon Master returned an empty narrative.");
				}
				// Embed before the write transaction; provider I/O must never happen inside the atomic commit below.
				const embeddedFacts = await embedCampaignFacts(newFacts, process.env.GEMINI_API_KEY);
				await refreshRequestLease();
				const turnTimestamp = Date.now();
				const recipient = campaign.characters.find((character) => character.userId === session.user.id);

				// Persist the complete response only after streaming ends, keeping narrative, loot, and currency atomic.
				const updatedCharacter = await prismaUnpooled.$transaction(async (transaction) => {
					if (clientDisconnected || workAbortController.signal.aborted) {
						throw new ChatRequestAbortedError();
					}
					const ownedLease = await transaction.campaign.updateMany({
						where: { id: campaign.id, activeRequestId: requestId },
						data: { activeRequestAt: new Date() },
					});
					if (ownedLease.count !== 1) {
						throw new CampaignRequestLeaseLostError();
					}
					await transaction.message.create({
						data: { role: messageRole, content: playerMessage, senderUserId: session.user.id, timestamp: new Date(turnTimestamp), campaign_id: campaign.id },
					});
					for (const [index, segment] of transcriptSegments.entries()) {
						await transaction.message.create({
							data: {
								role: segment.role,
								content: segment.content,
								speakerName: segment.role === "npc" ? segment.speakerName ?? null : null,
								timestamp: new Date(turnTimestamp + index + 1),
								campaign_id: campaign.id,
							},
						});
					}
					await persistCampaignFacts(transaction, campaign.id, embeddedFacts, structuredResponse.factLedger.resolvedFactIds);

					if (awards.length > 0) {
						await persistLootAwards(
							transaction,
							campaign.characters.map(({ id, name }) => ({ id, name })),
							awards,
							recipient?.id,
						);
					}
					if (memorySummary) {
						await transaction.campaign.update({ where: { id: campaign.id }, data: { memorySummary, memoryUpdatedAt: new Date() } });
					}

					return recipient
						? transaction.character.findUnique({
							where: { id: recipient.id },
							include: {
								inventoryItems: {
									include: { item: true },
									orderBy: { item: { name: "asc" } },
								},
								currency: true,
							},
						})
						: null;
				}, {
					maxWait: 10_000,
					timeout: 20_000,
				});

				await narrativeEventEvaluation?.commit();
				clearInterval(heartbeatTimer);
				await heartbeatInFlight;
				writeSseEvent(controller, encoder, "chunk", { text });
				writeSseEvent(controller, encoder, "metadata", {
					marker: "[METADATA]",
					text,
					segments: transcriptSegments,
					characterStatus,
					inventoryItems: updatedCharacter?.inventoryItems ?? [],
					currency: updatedCharacter?.currency ?? null,
					requestId,
				});
				await releaseRequestLease();
				console.info("Gemini turn persisted", { campaignId: campaign.id, requestId, totalMs: Date.now() - requestStartedAt });
				controller.close();
			} catch (error) {
				clearInterval(heartbeatTimer);
				await heartbeatInFlight;
				console.error("Gemini content stream failed:", error);
				await releaseRequestLease();
				if (!clientDisconnected) {
					const failure = error instanceof CampaignRequestLeaseLostError
						? { message: "This campaign response was superseded by a newer request." }
						: classifyGeminiError(error);
					writeSseEvent(controller, encoder, "error", { error: failure.message });
					controller.close();
				} else if (!streamCancelled) {
					controller.close();
				}
			} finally {
				request.signal.removeEventListener("abort", abortWork);
				clearInterval(heartbeatTimer);
			}
		},
		cancel() {
			streamCancelled = true;
			abortWork();
			clearInterval(heartbeatTimer);
		},
	});

	return new NextResponse(stream, {
		headers: {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-cache, no-transform",
			Connection: "keep-alive",
		},
	});
}
