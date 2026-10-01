/** Authenticated, campaign-scoped Hugging Face chat endpoint with Gemini-backed retrieval. */
import { getServerSession } from "next-auth";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { parseFactLedger } from "@/lib/ai/facts";
import { parseLootResponse } from "@/lib/ai/loot";
import { parseCampaignMemory } from "@/lib/ai/memory";
import { retrieveRelevantFacts, retrieveRelevantHistory, type RetrievableFact } from "@/lib/ai/memoryRetrieval";
import { parseCharacterStatusFooter, stripCharacterStatusFooter, stripConditionMetadata, stripInventoryLines } from "@/lib/ai/parser";
import { normalizeStoredTranscriptMessages, parseTranscriptSegments } from "@/lib/ai/transcript";
import { embedCampaignFacts, persistCampaignFacts } from "@/lib/ai/persistFacts";
import { persistLootAwards } from "@/lib/ai/persistLoot";
import { buildSystemPrompt } from "@/lib/ai/prompts";
import {
	classifyHuggingFaceError,
	createHuggingFaceChatStream,
	isHuggingFaceRateLimitError,
	shouldRetryHuggingFaceError,
	type HuggingFaceChatMessage,
} from "@/lib/ai/huggingface";
import type { EncounterState } from "@/lib/engine/rules";
import { prisma } from "@/lib/prisma";
import { getDirector } from "@/lib/narrative/server/container";

type ChatRequest = {
	campaignId?: unknown;
	message?: unknown;
	role?: unknown;
};

const streamMarkers = ["```loot-json", "```campaign-memory", "**Character Status**", "---\n**Character Status**", "---\r\n**Character Status**", "[[NPC_DIALOGUE:", "[NPC Dialogue:"];
const providerTimeoutMs = 60_000;
/** Assumed real seconds per campaign turn, feeding the Narrative Director's tension clock. */
const NARRATIVE_TICK_SECONDS = 60;
/** Raw tension sample (0-1) supplied to the Director while the campaign is in combat. */
const COMBAT_RAW_TENSION = 0.8;
/** Raw tension sample (0-1) supplied to the Director outside of combat. */
const DEFAULT_RAW_TENSION = 0.3;

/** Extracts quoted spoken dialogue from a player's open-ended action. */
function extractPlayerDialogue(message: string): string[] {
	return [...message.matchAll(/"([^"\r\n]+)"/g)].map((match) => match[1].trim()).filter(Boolean);
}

/** Extracts internal thought markers without treating them as spoken dialogue. */
function extractPlayerThoughts(message: string): string[] {
	return [...message.matchAll(/\*{1,2}([^*\r\n]+)\*{1,2}/g)].map((match) => match[1].trim()).filter(Boolean);
}

/**
 * Returns the narrative prefix that is safe to send before the final structured
 * loot block or Character Status footer can be identified.
 * @param text Complete model text received so far.
 * @param final Whether the model has finished and the complete text is available.
 * @returns Safe character count for the streamed narrative prefix.
 */
function getStreamableLength(text: string, final: boolean): number {
	if (final) {
		return text.length;
	}

	const markerIndex = streamMarkers
		.map((marker) => text.indexOf(marker))
		.filter((index) => index >= 0)
		.sort((left, right) => left - right)[0];
	if (markerIndex !== undefined) {
		return markerIndex;
	}

	// Hold only a possible split marker suffix; this lets normal narrative tokens through immediately.
	for (let length = Math.min(Math.max(...streamMarkers.map((marker) => marker.length)) - 1, text.length); length > 0; length -= 1) {
		const suffix = text.slice(-length);
		if (streamMarkers.some((marker) => marker.startsWith(suffix))) {
			return text.length - length;
		}
	}
	return text.length;
}

/** Writes one server-sent event using JSON data for chunk-safe client parsing. */
function writeSseEvent(controller: ReadableStreamDefaultController<Uint8Array>, encoder: TextEncoder, event: string, data: unknown): void {
	controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
}

/**
 * Normalizes persisted transcript messages to Hugging Face's user/assistant sequence.
 * @param messages Campaign history ordered oldest first.
 * @returns Validated role turns with adjacent same-role entries combined.
 */
function buildChatHistory(
	messages: Array<{ role: string; content: string; speakerName?: string | null }>,
): Array<Pick<HuggingFaceChatMessage, "role" | "content">> {
	const turns: Array<Pick<HuggingFaceChatMessage, "role" | "content">> = [];
	for (const entry of messages) {
		const role = entry.role === "ai" || entry.role === "npc" ? "assistant" : "user";
		const text = entry.role === "system"
			? `[Authoritative System Action]\n${entry.content}`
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
		messages: Array<{ role: string }>;
		characters: Array<{ name: string; level: number }>;
	},
	playerMessage: string,
	encounterState: EncounterState,
	retrievedEntities: string[],
	retrievedFactIds: string[],
): Promise<string | null> {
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
		const triggeredEvent = await director.evaluateDynamicEvent(
			{
				sessionId: narrativeSessionId,
				type: "WRITTEN_NARRATIVE",
				rawText: playerMessage,
				tick: campaign.messages.filter((message) => message.role === "user" || message.role === "system").length,
			},
			{
				tickSeconds: NARRATIVE_TICK_SECONDS,
				rawTension: encounterState === "IN_COMBAT" ? COMBAT_RAW_TENSION : DEFAULT_RAW_TENSION,
				entities: [...new Set([...campaign.characters.map((character) => character.name), ...retrievedEntities])],
				location: campaign.current_setting?.trim() || "unknown",
				timePhase: "unknown",
				tags: encounterState === "IN_COMBAT" ? ["combat"] : [],
			},
			{
				level: campaign.characters.length > 0
					? Math.round(campaign.characters.reduce((total, character) => total + character.level, 0) / campaign.characters.length)
					: undefined,
				activeFactIds: retrievedFactIds,
			},
		);
		return triggeredEvent?.promptFragment ?? null;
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

	if (typeof body.message !== "string" || body.message.trim().length === 0) {
		return NextResponse.json({ error: "Message text is required." }, { status: 400 });
	}

	const huggingFaceToken = process.env.HF_TOKEN?.trim();
	const huggingFaceModel = process.env.HF_MODEL?.trim();
	if (!huggingFaceToken || !huggingFaceModel) {
		return NextResponse.json({ error: "HF_TOKEN and HF_MODEL are required for campaign chat." }, { status: 500 });
	}
	if (!process.env.GEMINI_API_KEY) {
		return NextResponse.json({ error: "GEMINI_API_KEY is required for campaign retrieval and fact embeddings." }, { status: 500 });
	}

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
			// The complete transcript is required for long-range continuity and memory-tag recall.
			messages: { orderBy: { timestamp: "asc" } },
			encounterParticipants: { where: { isActive: true }, orderBy: { turnOrder: "asc" } },
			// Unresolved facts are the RAG system's durable memory beyond the windowed transcript.
			facts: { where: { resolvedAt: null }, orderBy: { createdAt: "asc" } },
		},
	});

	if (!campaign) {
		return NextResponse.json({ error: "You are not part of an active campaign." }, { status: 404 });
	}

	const messageRole = body.role === "system" ? "system" : "user";
	const playerMessage = body.message.trim();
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
	const staleRequestAt = new Date(Date.now() - providerTimeoutMs * 2);
	const lock = await prisma.campaign.updateMany({
		where: { id: campaign.id, OR: [{ activeRequestId: null }, { activeRequestAt: { lt: staleRequestAt } }] },
		data: { activeRequestId: requestId, activeRequestAt: new Date() },
	});
	if (lock.count !== 1) {
		return NextResponse.json({ error: "Another Dungeon Master response is already being generated for this campaign." }, { status: 409 });
	}

	// The database transcript remains complete; once a ledger exists, only recent turns plus that ledger enter the chat model.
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
	const contextMessages = campaign.memorySummary ? normalizedMessages.slice(-24) : normalizedMessages;
	const historicalTurns = buildChatHistory(contextMessages);
	// Older messages the windowed context above already dropped are still searchable through RAG.
	const olderMessages = campaign.memorySummary ? normalizedMessages.slice(0, -24) : [];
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
	const [retrievedHistory, retrievedFacts] = await Promise.all([
		retrieveRelevantHistory(
			olderMessages.map((entry) => ({
				id: entry.id,
				content: entry.content,
				speakerName: entry.speakerName,
				timestamp: new Date(entry.timestamp),
			})),
			playerMessage,
			{ apiKey: process.env.GEMINI_API_KEY },
		),
		retrieveRelevantFacts(retrievableFacts, playerMessage, { apiKey: process.env.GEMINI_API_KEY }),
	]);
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
	const narrativeEventHint = await runNarrativeDirectorTurn(
		campaign,
		playerMessage,
		encounterState,
		ragRetrievedEntities,
		[...ragRetrievedFactIds],
	);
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
	const dialogueRequirement = messageRole === "user"
		? `\n\nNON-NEGOTIABLE PLAYER EXPRESSION REQUIREMENT:\nText wrapped in **double asterisks** is the player's private internal thought; never present it as spoken dialogue. Text wrapped in quotation marks is the player's spoken dialogue and must appear verbatim in your narrative execution. Resolve both the thought and the exact spoken words without changing the player's action.\nPLAYER INTERNAL THOUGHTS:\n${extractPlayerThoughts(playerMessage).join("\n") || "None explicitly marked."}\nVERBATIM SPOKEN DIALOGUE:\n${extractPlayerDialogue(playerMessage).join("\n") || "None explicitly quoted."}`
		: "";
	const narrativeEventInstruction = narrativeEventHint
		? `\n\nDYNAMIC EVENT CUE (from the narrative tension engine; weave this naturally into your response as an emerging development, do not quote it verbatim):\n${narrativeEventHint}`
		: "";
	const systemInstruction = messageRole === "system"
		? `${systemPrompt}\n\nAUTHORITATIVE SYSTEM ACTION TO RESOLVE:\n${playerMessage}${narrativeEventInstruction}`
		: `${systemPrompt}${dialogueRequirement}${narrativeEventInstruction}`;
	const latestUserMessage = messageRole === "system"
		? "Resolve the authoritative system action provided in the system instruction."
		: playerMessage;
	const lastHistoricalTurn = historicalTurns.at(-1);
	if (lastHistoricalTurn?.role === "user") {
		lastHistoricalTurn.content += `\n\n${latestUserMessage}`;
	} else {
		historicalTurns.push({ role: "user", content: latestUserMessage });
	}
	const chatMessages: HuggingFaceChatMessage[] = [
		{ role: "system", content: systemInstruction },
		...historicalTurns,
	];

	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			let generatedText = "";
			let emittedLength = 0;
			const requestStartedAt = Date.now();
			try {
				// Open the SSE response before awaiting Hugging Face so a provider delay never looks like a frozen browser.
				writeSseEvent(controller, encoder, "status", { message: "The Dungeon Master is preparing a response..." });
				let responseStream: AsyncGenerator<string, void, unknown> | undefined;
				let lastProviderError: unknown;
				for (let attempt = 1; attempt <= 2; attempt += 1) {
					const controller = new AbortController();
					let timeoutId: ReturnType<typeof setTimeout> | undefined;
					try {
						const providerStream = createHuggingFaceChatStream({
							token: huggingFaceToken,
							model: huggingFaceModel,
							messages: chatMessages,
							signal: controller.signal,
						});
						responseStream = await Promise.race([
							providerStream,
							new Promise<never>((_, reject) => {
								timeoutId = setTimeout(() => {
									controller.abort();
									reject(new Error("Hugging Face did not start responding within 60 seconds."));
								}, providerTimeoutMs);
							}),
						]);
						lastProviderError = undefined;
						break;
					} catch (error) {
						lastProviderError = error;
						if (isHuggingFaceRateLimitError(error) || !shouldRetryHuggingFaceError(error)) {
							break;
						}
						if (attempt < 2) {
							await new Promise((resolve) => setTimeout(resolve, 400));
						}
					} finally {
						if (timeoutId) {
							clearTimeout(timeoutId);
						}
					}
				}
				if (!responseStream) {
					throw lastProviderError instanceof Error ? lastProviderError : new Error("Hugging Face did not start responding.");
				}
				console.info("Hugging Face stream started", { campaignId: campaign.id, requestId, model: huggingFaceModel, timeToStreamMs: Date.now() - requestStartedAt });
				for await (const chunkText of responseStream) {
					if (!chunkText) {
						continue;
					}
					generatedText += chunkText;
					const safeLength = getStreamableLength(generatedText, false);
					if (safeLength > emittedLength) {
						// Chunk text is encoded as JSON inside SSE so newlines and partial UTF-8 tokens remain transport-safe.
						writeSseEvent(controller, encoder, "chunk", { text: generatedText.slice(emittedLength, safeLength) });
						emittedLength = safeLength;
					}
				}

				const memoryResult = parseCampaignMemory(generatedText);
				const { narrative: withoutLootBlock, awards } = parseLootResponse(memoryResult.narrative);
				const factLedgerResult = parseFactLedger(withoutLootBlock);
				const characterStatus = parseCharacterStatusFooter(factLedgerResult.narrative);
				let text = stripInventoryLines(stripConditionMetadata(stripCharacterStatusFooter(factLedgerResult.narrative)))
					.replace(/\n{3,}/g, "\n\n")
					.trim();
				if (!text) {
					throw new Error("The Dungeon Master returned an empty response.");
				}
				// Embed before the write transaction; provider I/O must never happen inside the atomic commit below.
				const embeddedFacts = await embedCampaignFacts(factLedgerResult.newFacts, process.env.GEMINI_API_KEY);
				const spokenDialogue = extractPlayerDialogue(playerMessage);
				if (messageRole === "user" && spokenDialogue.some((dialogue) => !text.includes(dialogue))) {
					// Enforce only quoted speech verbatim; private thoughts must never be converted into spoken dialogue.
					const missingDialogue = spokenDialogue.filter((dialogue) => !text.includes(dialogue));
					text = `You say, "${missingDialogue.join('" and "')}"\n\n${text}`;
				}
				const knownNpcNames = [...new Set(
					normalizedMessages.flatMap((entry) => entry.role === "npc" && entry.speakerName ? [entry.speakerName] : []),
				)];
			const lastNpcSpeaker = [...normalizedMessages].reverse()
				.find((entry) => entry.role === "npc" && entry.speakerName)?.speakerName ?? null;
				const parsedTranscriptSegments = parseTranscriptSegments(
					text,
					false,
					campaign.characters.map((character) => character.name),
					knownNpcNames,
				lastNpcSpeaker,
				);
				const transcriptSegments = parsedTranscriptSegments.length > 0
					? parsedTranscriptSegments
					: [{ role: "ai" as const, content: text }];
				text = transcriptSegments.map((segment) => segment.content).join("\n\n");
				const turnTimestamp = Date.now();
				const recipient = campaign.characters.find((character) => character.userId === session.user.id);

				// Persist the complete response only after streaming ends, keeping narrative, loot, and currency atomic.
				const updatedCharacter = await prisma.$transaction(async (transaction) => {
					await transaction.message.create({
						data: { role: messageRole, content: playerMessage, timestamp: new Date(turnTimestamp), campaign_id: campaign.id },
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
					await persistCampaignFacts(transaction, campaign.id, embeddedFacts, factLedgerResult.resolvedFactIds);

					if (awards.length > 0) {
						await persistLootAwards(
							transaction,
							campaign.characters.map(({ id, name }) => ({ id, name })),
							awards,
							recipient?.id,
						);
					}
					if (memoryResult.summary) {
						await transaction.campaign.update({ where: { id: campaign.id }, data: { memorySummary: memoryResult.summary, memoryUpdatedAt: new Date() } });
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
				});

				if (text.length > emittedLength) {
					writeSseEvent(controller, encoder, "chunk", { text: text.slice(emittedLength) });
				}
				writeSseEvent(controller, encoder, "metadata", {
					marker: "[METADATA]",
					text,
					segments: transcriptSegments,
					characterStatus,
					inventoryItems: updatedCharacter?.inventoryItems ?? [],
					currency: updatedCharacter?.currency ?? null,
					requestId,
				});
				await prisma.campaign.updateMany({ where: { id: campaign.id, activeRequestId: requestId }, data: { activeRequestId: null, activeRequestAt: null } });
				console.info("Hugging Face turn persisted", { campaignId: campaign.id, requestId, totalMs: Date.now() - requestStartedAt });
				controller.close();
			} catch (error) {
				console.error("Hugging Face content stream failed:", error);
				await prisma.campaign.updateMany({ where: { id: campaign.id, activeRequestId: requestId }, data: { activeRequestId: null, activeRequestAt: null } });
				const failure = classifyHuggingFaceError(error);
				writeSseEvent(controller, encoder, "error", {
					error: failure.message,
				});
				controller.close();
			}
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
