/** Authenticated, campaign-scoped Gemini text chat endpoint. */
import { getServerSession } from "next-auth";
import { GoogleGenAI, type GenerateContentResponse } from "@google/genai";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { parseLootResponse } from "@/lib/ai/loot";
import { parseCampaignMemory } from "@/lib/ai/memory";
import { parseCharacterStatusFooter, stripCharacterStatusFooter, stripConditionMetadata, stripInventoryLines } from "@/lib/ai/parser";
import { persistLootAwards } from "@/lib/ai/persistLoot";
import { buildSystemPrompt } from "@/lib/ai/prompts";
import { isValidNpcSpeakerName, parseTranscriptSegments } from "@/lib/ai/transcript";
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

const providerTimeoutMs = 60_000;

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
	messages: Array<{ role: string; content: string; speakerName?: string | null }>,
): GeminiTextTurn[] {
	const turns: GeminiTextTurn[] = [];
	for (const entry of messages) {
		const role = entry.role === "ai" || entry.role === "npc" ? "model" : "user";
		const text = entry.role === "system"
			? `[Authoritative System Action]\n${entry.content}`
			: entry.role === "npc"
				? `[NPC Dialogue: ${entry.speakerName ?? "NPC"}]\n${entry.content}`
				: entry.role === "user" && entry.speakerName
					? `[Player Character: ${entry.speakerName}]\n${entry.content}`
				: entry.content;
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
 * @returns A streamed response and persisted narrator/NPC transcript segments, or an HTTP error.
 * @sideEffects Calls Gemini and persists the player turn, named transcript segments, loot, and memory.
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
			encounterParticipants: { where: { isActive: true }, orderBy: { turnOrder: "asc" } },
		},
	});

	if (!campaign) {
		return NextResponse.json({ error: "You are not part of an active campaign." }, { status: 404 });
	}

	const messageRole = body.role === "system" ? "system" : "user";
	const playerMessage = body.message.trim();
	const playerCharacterName = campaign.characters.find((character) => character.userId === session.user.id)?.name
		?? session.user.name
		?? "Player";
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

	// A memory ledger replaces old transcript turns; campaigns without one keep the full legacy context.
	const [queriedMessages, knownNpcSpeakers] = await Promise.all([
		prisma.message.findMany({
			where: { campaign_id: campaign.id },
			orderBy: { timestamp: campaign.memorySummary ? "desc" : "asc" },
			...(campaign.memorySummary ? { take: 24 } : {}),
			select: { role: true, content: true, speakerName: true },
		}),
		prisma.message.findMany({
			where: { campaign_id: campaign.id, role: "npc", speakerName: { not: null } },
			distinct: ["speakerName"],
			select: { speakerName: true },
		}),
	]);
	const contextMessages = campaign.memorySummary ? queriedMessages.reverse() : queriedMessages;

	const requestId = randomUUID();
	const staleRequestAt = new Date(Date.now() - providerTimeoutMs * 2);
	const lock = await prisma.campaign.updateMany({
		where: { id: campaign.id, OR: [{ activeRequestId: null }, { activeRequestAt: { lt: staleRequestAt } }] },
		data: { activeRequestId: requestId, activeRequestAt: new Date() },
	});
	if (lock.count !== 1) {
		return NextResponse.json({ error: "Another Dungeon Master response is already being generated for this campaign." }, { status: 409 });
	}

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
	const systemInstruction = messageRole === "system"
		? `${systemPrompt}\n\nAUTHORITATIVE SYSTEM ACTION TO RESOLVE:\n${playerMessage}`
		: systemPrompt;
	const contents: GeminiTextTurn[] = [
		...historicalTurns,
		{
			role: "user",
			parts: [{
				text: messageRole === "system"
					? "Resolve the authoritative system action provided in the system instruction."
					: `[Player Character: ${playerCharacterName}]\nPlayer action:\n${playerMessage}`,
			}],
		},
	];

	const encoder = new TextEncoder();
	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			let generatedText = "";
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
					}
					nextChunk = await responseIterator.next();
				}

				const memoryResult = parseCampaignMemory(generatedText);
				const { narrative: withoutLootBlock, awards } = parseLootResponse(memoryResult.narrative);
				const characterStatus = parseCharacterStatusFooter(withoutLootBlock);
				const text = stripInventoryLines(stripConditionMetadata(stripCharacterStatusFooter(withoutLootBlock)))
					.replace(/\n{3,}/g, "\n\n")
					.trim();
				if (!text) {
					throw new Error("The Dungeon Master returned an empty response.");
				}
				// Buffer until cleanup is complete so malformed inventory text is never briefly shown in chat.
				writeSseEvent(controller, encoder, "chunk", { text });
				const knownNpcNames = knownNpcSpeakers.flatMap((entry) =>
					entry.speakerName && isValidNpcSpeakerName(entry.speakerName)
						? [entry.speakerName]
						: [],
				);
				const transcriptSegments = parseTranscriptSegments(
					text,
					false,
					campaign.characters.map((character) => character.name),
					knownNpcNames,
				);
				if (transcriptSegments.length === 0) {
					throw new Error("The Dungeon Master returned no readable transcript segments.");
				}
				const recipient = campaign.characters.find((character) => character.userId === session.user.id);

				// Persist the complete response only after streaming ends, keeping narrative, loot, and currency atomic.
				const updatedCharacter = await prisma.$transaction(async (transaction) => {
					const responseTimestamp = new Date();
					await transaction.message.create({
						data: {
							role: messageRole,
							content: playerMessage,
							speakerName: messageRole === "user" ? playerCharacterName : null,
							timestamp: responseTimestamp,
							campaign_id: campaign.id,
						},
					});
					const transcriptMessages = [];
					for (const [index, segment] of transcriptSegments.entries()) {
						transcriptMessages.push(await transaction.message.create({
							data: {
								role: segment.role,
								content: segment.content,
								speakerName: segment.speakerName,
								timestamp: new Date(responseTimestamp.getTime() + index + 1),
								campaign_id: campaign.id,
							},
						}));
					}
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

					const character = recipient
						? await transaction.character.findUnique({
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
					return { character, transcriptMessages };
				});

				writeSseEvent(controller, encoder, "metadata", {
					marker: "[METADATA]",
					messages: updatedCharacter.transcriptMessages,
					characterStatus,
					inventoryItems: updatedCharacter.character?.inventoryItems ?? [],
					currency: updatedCharacter.character?.currency ?? null,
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
