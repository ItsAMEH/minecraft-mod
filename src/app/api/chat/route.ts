/** Authenticated, campaign-scoped Gemini text chat endpoint. */
import { getServerSession } from "next-auth";
import { GoogleGenAI, type GenerateContentResponse } from "@google/genai";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { parseLootResponse } from "@/lib/ai/loot";
import { parseCampaignMemory } from "@/lib/ai/memory";
import { parseCharacterStatusFooter, stripCharacterStatusFooter, stripConditionMetadata } from "@/lib/ai/parser";
import { persistLootAwards } from "@/lib/ai/persistLoot";
import { buildSystemPrompt } from "@/lib/ai/prompts";
import { classifyGeminiError, isGeminiRateLimitError } from "@/lib/ai/providerErrors";
import { generateGeminiContentStreamWithFallback } from "@/lib/ai/gemini";
import type { EncounterState } from "@/lib/engine/rules";
import { prisma } from "@/lib/prisma";

type ChatRequest = {
	campaignId?: unknown;
	message?: unknown;
	role?: unknown;
};

type GeminiTextTurn = {
	role: "user" | "model";
	parts: Array<{ text: string }>;
};

const streamMarkers = ["```loot-json", "```campaign-memory", "**Character Status**", "---\n**Character Status**", "---\r\n**Character Status**"];
const providerTimeoutMs = 60_000;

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
 * @param text Complete Gemini text received so far.
 * @param final Whether Gemini has finished and the complete text is available.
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
 * Normalizes persisted transcript messages to Gemini's user/model turn sequence.
 * @param messages Campaign history ordered oldest first.
 * @returns Validated role turns with adjacent same-role entries combined.
 */
function buildGeminiHistory(
	messages: Array<{ role: string; content: string }>,
): GeminiTextTurn[] {
	const turns: GeminiTextTurn[] = [];
	for (const entry of messages) {
		const role = entry.role === "ai" ? "model" : "user";
		const text = entry.role === "system" ? `[Authoritative System Action]\n${entry.content}` : entry.content;
		const previous = turns.at(-1);
		if (previous?.role === role) {
			previous.parts[0].text += `\n\n${text}`;
		} else {
			turns.push({ role, parts: [{ text }] });
		}
	}

	if (turns[0]?.role === "model") {
		turns.unshift({
			role: "user",
			parts: [{ text: "Continue this existing campaign conversation using the transcript that follows." }],
		});
	}
	return turns;
}

/**
 * Generates and stores one Dungeon Master response to a player or system action.
 * @param request JSON containing campaignId, message, and optional role.
 * @returns The generated response or an HTTP error.
 * @sideEffects Calls Gemini and persists both sides of the conversation.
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

	if (!process.env.GEMINI_API_KEY) {
		return NextResponse.json({ error: "GEMINI_API_KEY is not configured." }, { status: 500 });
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

	// The database transcript remains complete; once a ledger exists, only recent turns plus that ledger enter Gemini.
	const contextMessages = campaign.memorySummary ? campaign.messages.slice(-24) : campaign.messages;
	const historicalTurns = buildGeminiHistory(contextMessages);
	const systemPrompt = buildSystemPrompt(
		campaign.characters,
		[
			campaign.current_setting ? `World Setting: ${campaign.current_setting}` : null,
			campaign.genre ? `Genre: ${campaign.genre}` : null,
			campaign.plot ? `Player Plot: ${campaign.plot}` : null,
		].filter((entry): entry is string => Boolean(entry)).join("\n"),
		campaign.memorySummary,
	);
	const dialogueRequirement = messageRole === "user"
		? `\n\nNON-NEGOTIABLE PLAYER EXPRESSION REQUIREMENT:\nText wrapped in **double asterisks** is the player's private internal thought; never present it as spoken dialogue. Text wrapped in quotation marks is the player's spoken dialogue and must appear verbatim in your narrative execution. Resolve both the thought and the exact spoken words without changing the player's action.\nPLAYER INTERNAL THOUGHTS:\n${extractPlayerThoughts(playerMessage).join("\n") || "None explicitly marked."}\nVERBATIM SPOKEN DIALOGUE:\n${extractPlayerDialogue(playerMessage).join("\n") || "None explicitly quoted."}`
		: "";
	const systemInstruction = messageRole === "system"
		? `${systemPrompt}\n\nAUTHORITATIVE SYSTEM ACTION TO RESOLVE:\n${playerMessage}`
		: `${systemPrompt}${dialogueRequirement}`;
	const contents: GeminiTextTurn[] = [
		...historicalTurns,
		{
			role: "user",
			parts: [{ text: messageRole === "system" ? "Resolve the authoritative system action provided in the system instruction." : playerMessage }],
		},
	];

	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			let generatedText = "";
			let emittedLength = 0;
			const requestStartedAt = Date.now();
			try {
				// Open the SSE response before awaiting Gemini so a provider delay never looks like a frozen browser.
				writeSseEvent(controller, encoder, "status", { message: "The Dungeon Master is preparing a response..." });
				const gemini = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
				let responseIterator: AsyncGenerator<GenerateContentResponse, void, unknown> | undefined;
				let firstChunk: IteratorResult<GenerateContentResponse, void> | undefined;
				let lastProviderError: unknown;
				for (let attempt = 1; attempt <= 2; attempt += 1) {
					const candidateIterator = generateGeminiContentStreamWithFallback(gemini, {
						contents,
						config: { systemInstruction },
					});
					let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
					try {
						firstChunk = await Promise.race([
							candidateIterator.next(),
							new Promise<never>((_, reject) => {
								timeoutHandle = setTimeout(() => reject(new Error("Gemini did not start responding within 60 seconds.")), providerTimeoutMs);
							}),
						]);
						responseIterator = candidateIterator;
						lastProviderError = undefined;
						break;
					} catch (error) {
						lastProviderError = error;
						if (isGeminiRateLimitError(error)) {
							break;
						}
						if (attempt < 2) {
							await new Promise((resolve) => setTimeout(resolve, 400));
						}
					} finally {
						if (timeoutHandle) {
							clearTimeout(timeoutHandle);
						}
					}
				}
				if (!responseIterator || !firstChunk) {
					throw lastProviderError instanceof Error ? lastProviderError : new Error("Gemini did not start responding.");
				}
				console.info("Gemini stream started", { campaignId: campaign.id, requestId, timeToStreamMs: Date.now() - requestStartedAt });
				let nextChunk = firstChunk;
				while (!nextChunk.done) {
					const chunk = nextChunk.value;
					const chunkText = chunk.text ?? "";
					if (chunkText) {
						generatedText += chunkText;
						const safeLength = getStreamableLength(generatedText, false);
						if (safeLength > emittedLength) {
							// Chunk text is encoded as JSON inside SSE so newlines and partial UTF-8 tokens remain transport-safe.
							writeSseEvent(controller, encoder, "chunk", { text: generatedText.slice(emittedLength, safeLength) });
							emittedLength = safeLength;
						}
					}
					nextChunk = await responseIterator.next();
				}

				const memoryResult = parseCampaignMemory(generatedText);
				const { narrative: withoutLootBlock, awards } = parseLootResponse(memoryResult.narrative);
				const characterStatus = parseCharacterStatusFooter(withoutLootBlock);
				let text = stripConditionMetadata(stripCharacterStatusFooter(withoutLootBlock))
					.replace(/\n{3,}/g, "\n\n")
					.trim();
				if (!text) {
					throw new Error("The Dungeon Master returned an empty response.");
				}
				const spokenDialogue = extractPlayerDialogue(playerMessage);
				if (messageRole === "user" && spokenDialogue.some((dialogue) => !text.includes(dialogue))) {
					// Enforce only quoted speech verbatim; private thoughts must never be converted into spoken dialogue.
					const missingDialogue = spokenDialogue.filter((dialogue) => !text.includes(dialogue));
					text = `You say, "${missingDialogue.join('" and "')}"\n\n${text}`;
				}
				const recipient = campaign.characters.find((character) => character.userId === session.user.id);

				// Persist the complete response only after streaming ends, keeping narrative, loot, and currency atomic.
				const updatedCharacter = await prisma.$transaction(async (transaction) => {
					await transaction.message.create({
						data: { role: messageRole, content: playerMessage, campaign_id: campaign.id },
					});
					await transaction.message.create({
						data: { role: "ai", content: text, campaign_id: campaign.id },
					});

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
					characterStatus,
					inventoryItems: updatedCharacter?.inventoryItems ?? [],
					currency: updatedCharacter?.currency ?? null,
					requestId,
				});
				await prisma.campaign.updateMany({ where: { id: campaign.id, activeRequestId: requestId }, data: { activeRequestId: null, activeRequestAt: null } });
				console.info("Gemini turn persisted", { campaignId: campaign.id, requestId, totalMs: Date.now() - requestStartedAt });
				controller.close();
			} catch (error) {
				console.error("Gemini content stream failed:", error);
				await prisma.campaign.updateMany({ where: { id: campaign.id, activeRequestId: requestId }, data: { activeRequestId: null, activeRequestAt: null } });
				const failure = classifyGeminiError(error);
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
