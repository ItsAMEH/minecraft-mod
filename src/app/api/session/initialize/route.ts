/** Initializes a campaign opening or returns a recap through Gemini text generation. */
import { getServerSession } from "next-auth";
import { GoogleGenAI } from "@google/genai";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { starterEquipmentSlots, type LootAward } from "@/lib/ai/loot";
import { stripConditionMetadata } from "@/lib/ai/parser";
import { persistLootAwards } from "@/lib/ai/persistLoot";
import { buildSystemPrompt } from "@/lib/ai/prompts";
import { extractCharacterStatOverrides } from "@/lib/ai/characterOverrides";
import { generateGeminiContentWithFallback } from "@/lib/ai/gemini";
import { classifyGeminiError } from "@/lib/ai/providerErrors";
import {
	parseStructuredChatResponse,
	structuredCampaignResponseInstruction,
	structuredChatResponseJsonSchema,
	toStructuredLootAwards,
} from "@/lib/ai/structuredChatResponse";
import { prisma, prismaUnpooled } from "@/lib/prisma";

type InitializeRequest = { campaignId?: unknown; skipRecap?: unknown };

function renderNarrativeSegments(segments: Array<{ type: "narration" | "npc"; speakerName: string; text: string }>): string {
	return segments
		.map((segment) => segment.type === "npc" ? `**${segment.speakerName}:** ${segment.text}` : segment.text)
		.join("\n\n");
}

/**
 * Generates a single opening message for a new campaign or recap for a returning player.
 * @param request JSON containing the campaign ID.
 * @returns Opening text or a short campaign recap.
 * @sideEffects May call Gemini and persists a generated opening message.
 */
export async function POST(request: Request): Promise<NextResponse> {
	const session = await getServerSession(authOptions);

	if (!session?.user?.id) {
		return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
	}

	let body: InitializeRequest;

	let requestLockId: string | null = null;
	try {
		body = (await request.json()) as InitializeRequest;
	} catch {
		return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
	}

	if (typeof body.campaignId !== "string" || body.campaignId.trim().length === 0) {
		return NextResponse.json({ error: "Campaign ID is required." }, { status: 400 });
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
			messages: { orderBy: { timestamp: "asc" } },
		},
	});

	if (!campaign) {
		return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
	}

	try {
		const plot = campaign.plot?.trim() ?? "";
		const statOverrides = new Map(
			campaign.characters.flatMap((character) => {
				const overrides = plot
					? extractCharacterStatOverrides(plot, character.name, campaign.characters.length)
					: null;
				return overrides ? [[character.id, overrides] as const] : [];
			}),
		);
		if (statOverrides.size > 0) {
			await prisma.$transaction(
				[...statOverrides.entries()].map(([id, overrides]) => prisma.character.update({ where: { id }, data: overrides })),
			);
		}
		const effectiveCharacters = campaign.characters.map((character) => ({
			...character,
			...(statOverrides.get(character.id) ?? {}),
		}));
		const recipient = effectiveCharacters.find((character) => character.userId === session.user.id);
		const characterStats = recipient
			? {
				strength: recipient.strength,
				dexterity: recipient.dexterity,
				constitution: recipient.constitution,
				intelligence: recipient.intelligence,
				wisdom: recipient.wisdom,
				charisma: recipient.charisma,
			}
			: null;
		const hasOpening = campaign.messages.some((entry) => entry.role === "ai" || entry.role === "npc");
		if (hasOpening && body.skipRecap === true) {
			return NextResponse.json({ mode: "ready", characterStatus: null, characterStats });
		}
		if (hasOpening && campaign.memorySummary?.trim()) {
			return NextResponse.json({ mode: "recap", summary: campaign.memorySummary, characterStatus: null, characterStats });
		}

		const lockId = randomUUID();
		const staleRequestAt = new Date(Date.now() - 120_000);
		const lock = await prisma.campaign.updateMany({
			where: { id: campaign.id, OR: [{ activeRequestId: null }, { activeRequestAt: { lt: staleRequestAt } }] },
			data: { activeRequestId: lockId, activeRequestAt: new Date() },
		});
		if (lock.count !== 1) {
			return NextResponse.json({ error: "The Dungeon Master is already preparing this campaign. Wait a moment and try again." }, { status: 409 });
		}
		requestLockId = lockId;
		const gemini = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
		const systemInstruction = buildSystemPrompt(
			effectiveCharacters,
			[
				campaign.current_setting ? `World Setting: ${campaign.current_setting}` : null,
				campaign.genre ? `Genre: ${campaign.genre}` : null,
				campaign.plot ? `Player Plot: ${campaign.plot}` : null,
			].filter((entry): entry is string => Boolean(entry)).join("\n"),
			campaign.memorySummary,
		);
		if (campaign.messages.length === 0 || !hasOpening) {
			const charactersNeedingStarterGear = campaign.current_setting || plot
				? campaign.characters.filter((character) => character.inventoryItems.length === 0)
				: [];
			const starterGearInstruction = charactersNeedingStarterGear.length > 0
				? `\n\nSTARTER GEAR AND MONEY ARE REQUIRED ON THIS FIRST TURN. Generate exactly one modest, personalized item for each equipment slot (${starterEquipmentSlots.join(", ")}) for each of these characters whose inventory is empty: ${charactersNeedingStarterGear.map((character) => `${character.name} (character creation concept: ${character.description?.trim() || "none provided"}; class: ${character.class}; plot and story context: ${plot || "none provided"})`).join("; ")}. Treat concrete possessions, needs, affiliations, setting details, and constraints established in the player-authored plot/story as authoritative even when they were not mentioned during character creation. Cover every listed slot exactly once per character. Use a practical weapon in main_hand, a shield or off-hand tool in off_hand, protective body gear in body, and fitting modest head, hand, foot, and accessory items. Every item must include the exact characterName, slot, type, positive quantity, and isEquipped:true. Also award one plot-contextual starting currency entry for each character, using exact characterName and a reasonable denomination/amount based on the campaign's setting, plot, social position, and immediate circumstances. Do not award generic identical kits or arbitrary wealth. Use the character creation concept together with the campaign plot/story, class, and actual roster stats; plot-established item details take precedence when they conflict. Put all starter items and currency only in loot.items and loot.currency.`
				: "";
			const plotInstruction = plot
				? " The complete player-authored context/story in Active Campaign Context is authoritative. Continue directly from the final event, location, and unresolved action in that story, preserving its established characters, conflicts, stakes, factions, relationships, and constraints. Do not restart, replace, summarize, or merely restate the story; dramatize what happens next as an immediate playable situation."
				: " No player-authored plot premise exists: create a distinctive, highly original opening for this campaign. Choose a fresh combination of location, immediate disruption, stakes, and NPC dynamics that fits the setting, genre, and character concept; avoid stock or repeatedly used hooks such as a wounded courier chased by thugs unless specifically established by player input. Give the player a consequential, playable situation without dumping the whole plot.";
			const openingSystemInstruction = `${systemInstruction}${starterGearInstruction}\n\nThis is the first story response. Introduce yourself as the Dungeon Master, welcome the players to this platform's persistent role-playing game, explain that they control their characters through open-ended typed actions, and then begin the campaign.${plotInstruction} Do not ask the players to repeat setting, character concept, plot, or stats already provided by the platform.\n\n${structuredCampaignResponseInstruction}`;
			const openingRequest = plot
				? `Introduce yourself as the Dungeon Master and introduce the game, then continue from the last part of the complete player-authored context/story. Use its final unresolved moment as the starting point, use the exact character concepts and authoritative roster stats, and invite the players to act.`
				: campaign.current_setting
					? `Introduce yourself as the Dungeon Master and introduce the game, then open the campaign in ${campaign.current_setting}. Establish its first immediate conflict or decision, use the exact character concepts and roster stats, and invite the players to act.`
					: "Introduce yourself as the Dungeon Master and introduce this persistent open-ended role-playing game. Welcome the party, then ask them to choose their preferred world setting before establishing the world or immediate scene. Acknowledge that character concepts and starting stats are already supplied by the platform.";
			const openingRequestWithLoot = `${openingRequest}${charactersNeedingStarterGear.length > 0 ? " Award the required individualized starter gear in loot.items and loot.currency." : ""}`;
			const response = await generateGeminiContentWithFallback(gemini, {
				contents: [{
					role: "user",
					parts: [{ text: openingRequestWithLoot }],
				}],
				// Use the same constrained contract as chat so only validated narrative is exposed to players.
				config: {
					systemInstruction: openingSystemInstruction,
					responseMimeType: "application/json",
					responseJsonSchema: structuredChatResponseJsonSchema,
				},
			});
			const generatedText = response.text?.trim();

			if (!generatedText) {
				return NextResponse.json({ error: "The Dungeon Master returned an empty opening." }, { status: 502 });
			}
			const openingResponse = parseStructuredChatResponse(generatedText);
			const openingText = renderNarrativeSegments(openingResponse.segments);
			let starterAwards = toStructuredLootAwards(openingResponse);
			const hasStarterSet = (characterName: string, awards: LootAward[]) => {
				const slots = new Set(awards
					.filter((award) => award.kind === "item" && award.characterName?.toLocaleLowerCase() === characterName.toLocaleLowerCase())
					.map((award) => award.kind === "item" ? award.slot : null));
				return starterEquipmentSlots.every((slot) => slots.has(slot));
			};
			const hasStarterCurrency = (characterName: string, awards: LootAward[]) => awards.some(
				(award) => award.kind === "currency" && award.characterName?.toLocaleLowerCase() === characterName.toLocaleLowerCase(),
			);
			let missingStarterCharacters = charactersNeedingStarterGear.filter(
				(character) => !hasStarterSet(character.name, starterAwards) || !hasStarterCurrency(character.name, starterAwards),
			);

			if (missingStarterCharacters.length > 0) {
				const retry = await generateGeminiContentWithFallback(gemini, {
					contents: [{
						role: "user",
						parts: [{
							text: `The opening response did not contain complete body-part coverage and contextual money. Return a complete valid JSON response matching the supplied schema. Keep story to one brief narration segment; put the missing items and currency only in loot.items and loot.currency. Include exactly one modest item in each required missing slot (${starterEquipmentSlots.join(", ")}) and one plot-contextual currency award for each character listed below. Every item must include characterName exactly as written, its slot, a positive quantity, and isEquipped:true. Every currency award must use characterName exactly as written and a reasonable amount based on the campaign plot. Use plot-established possessions, needs, affiliations, and constraints when choosing item names and types, even when the character creation concept is empty or different. Missing profiles: ${missingStarterCharacters.map((character) => `${character.name}: concept=${character.description?.trim() || "none provided"}; plot/story=${plot || "none provided"}; class=${character.class}; STR=${character.strength}; DEX=${character.dexterity}; CON=${character.constitution}; INT=${character.intelligence}; WIS=${character.wisdom}; CHA=${character.charisma}`).join(" | ")}`,
						}],
					}],
					config: {
						systemInstruction: `${systemInstruction}${starterGearInstruction}\n\n${structuredCampaignResponseInstruction}`,
						responseMimeType: "application/json",
						responseJsonSchema: structuredChatResponseJsonSchema,
					},
				});
				const retryText = retry.text?.trim() ?? "";
				if (retryText) {
					starterAwards = [...starterAwards, ...toStructuredLootAwards(parseStructuredChatResponse(retryText))];
				}
				missingStarterCharacters = charactersNeedingStarterGear.filter(
					(character) => !hasStarterSet(character.name, starterAwards) || !hasStarterCurrency(character.name, starterAwards),
				);
			}

			if (missingStarterCharacters.length > 0) {
				console.error("Starter gear generation was incomplete for campaign:", campaign.id);
				return NextResponse.json({ error: "The Dungeon Master could not generate a complete starter kit for every character. Retry campaign start." }, { status: 502 });
			}

			const normalizedAwards = starterAwards.map((award) => {
				if (award.kind !== "item" || !charactersNeedingStarterGear.some((character) => character.name.toLocaleLowerCase() === award.characterName?.toLocaleLowerCase())) {
					return award;
				}
				const shield = typeof award.statModifiers.shieldBonus === "number" && award.statModifiers.shieldBonus > 0;
				const slot = award.slot ?? (award.type === "WEAPON" ? "main_hand" : award.type === "ARMOR" ? shield ? "off_hand" : "body" : null);
				return { ...award, slot, isEquipped: Boolean(slot) };
			});
			const characterStatus = openingResponse.characterStatus;
			const text = stripConditionMetadata(openingText);
			const updatedCharacter = await prismaUnpooled.$transaction(async (transaction) => {
				await transaction.message.create({ data: { role: "ai", content: text, campaign_id: campaign.id } });
				if (openingResponse.campaignMemory.trim()) {
					await transaction.campaign.update({ where: { id: campaign.id }, data: { memorySummary: openingResponse.campaignMemory.trim(), memoryUpdatedAt: new Date() } });
				}
				// Commit the opening and every named starter award together so a campaign cannot start with partial loadouts.
				await persistLootAwards(
					transaction,
					campaign.characters.map(({ id, name }) => ({ id, name })),
					normalizedAwards,
				);
				return recipient
					? transaction.character.findUnique({
						where: { id: recipient.id },
						include: { inventoryItems: { include: { item: true }, orderBy: { item: { name: "asc" } } }, currency: true },
					})
					: null;
			}, {
				maxWait: 10_000,
				timeout: 20_000,
			});

			return NextResponse.json({
				mode: "opening",
				text,
				characterStatus,
				characterStats,
				inventoryItems: updatedCharacter?.inventoryItems ?? [],
				currency: updatedCharacter?.currency ?? null,
			});
		}

		const response = await generateGeminiContentWithFallback(gemini, {
			contents: [{
				role: "user",
				parts: [{ text: `Campaign: ${campaign.name}\nSetting: ${campaign.current_setting ?? "Unspecified"}\nParty: ${campaign.characters.map((character) => `${character.name} (${character.class})`).join(", ")}\n\nContinuity ledger:\n${campaign.memorySummary ?? "None yet"}\n\nRecent transcript:\n${campaign.messages.slice(-24).map((entry) => `${entry.role === "npc" && entry.speakerName ? `NPC ${entry.speakerName}` : entry.role}: ${entry.content}`).join("\n")}` }],
			}],
			config: {
				// Keep the same complete campaign system prompt for recap calls, then specialize the current task.
				systemInstruction: `${systemInstruction}\n\nFor this invocation, summarize the party, recent plot, current threats, unresolved objectives, and immediate situation accurately and concisely. Do not invent facts.\n\n${structuredCampaignResponseInstruction}`,
				responseMimeType: "application/json",
				responseJsonSchema: structuredChatResponseJsonSchema,
			},
		});

		const recapResponse = parseStructuredChatResponse(response.text?.trim() ?? "");
		if (recapResponse.campaignMemory.trim()) {
			await prisma.campaign.update({ where: { id: campaign.id }, data: { memorySummary: recapResponse.campaignMemory.trim(), memoryUpdatedAt: new Date() } });
		}
		const characterStatus = recapResponse.characterStatus;
		const summary = stripConditionMetadata(renderNarrativeSegments(recapResponse.segments)) || "No recap is available yet.";
		return NextResponse.json({ mode: "recap", summary, characterStatus, characterStats });
	} catch (error) {
		console.error("Session initialization failed:", error);
		const failure = classifyGeminiError(error);
		return NextResponse.json({ error: failure.message }, { status: failure.status });
	} finally {
		if (requestLockId) {
			try {
				await prisma.campaign.updateMany({ where: { id: campaign.id, activeRequestId: requestLockId }, data: { activeRequestId: null, activeRequestAt: null } });
			} catch (error) {
				console.error("Session initialization lock cleanup failed:", error);
			}
		}
	}
}
