import { describe, expect, it } from "vitest";
import {
	parseStructuredChatResponse,
	structuredCampaignResponseInstruction,
	structuredChatResponseJsonSchema,
	toStructuredLootAwards,
	type StructuredChatResponse,
} from "@/lib/ai/structuredChatResponse";
import { BASE_SYSTEM_PROMPT } from "@/lib/ai/prompts";

const validResponse: StructuredChatResponse = {
	segments: [
		{ type: "narration", speakerName: "", text: "The rain eases." },
		{ type: "npc", speakerName: "Lirael Vaelen", text: "We should move." },
	],
	characterStatus: { state: "Healthy", str: 50, dex: 50, end: 50, tal: 50, inventory: "Iron sword x1" },
	campaignMemory: "Lirael and Rin traveled north.",
	loot: {
		items: [{ itemName: "Iron key", characterName: "", type: "MISC", quantity: 1, slot: "none", isEquipped: false, baseValue: 0, statModifiers: {} }],
		currency: [{ characterName: "", copper: 0, silver: 0, gold: 2, platinum: 0 }],
	},
	factLedger: {
		newFacts: [{ what: "They found a key.", who: ["Rin"], when: "Today", where: "The keep", why: "It opened a gate.", permanent: false }],
		resolvedFactIds: ["FACT_OLD"],
	},
};

describe("structured Campaign AI response", () => {
	it("parses the full required response contract", () => {
		expect(parseStructuredChatResponse(JSON.stringify(validResponse))).toEqual(validResponse);
	});

	it("rejects malformed JSON and unexpected fields", () => {
		expect(() => parseStructuredChatResponse("{ malformed" )).toThrow("invalid structured JSON");
		expect(() => parseStructuredChatResponse(JSON.stringify({ ...validResponse, leakedField: "raw facts" })))
			.toThrow("did not match the required structured format");
	});

	it("rejects blank NPC speakers and overlong campaign memory", () => {
		const blankNpc = { ...validResponse, segments: [{ type: "npc", speakerName: " ", text: "Hello." }] };
		const longMemory = { ...validResponse, campaignMemory: "x".repeat(12_001) };

		expect(() => parseStructuredChatResponse(JSON.stringify(blankNpc))).toThrow("invalid narrative");
		expect(() => parseStructuredChatResponse(JSON.stringify(longMemory))).toThrow("invalid narrative");
	});

	it("does not request legacy free-form markers or fenced machine blocks", () => {
		expect(BASE_SYSTEM_PROMPT).toContain("Return exactly one JSON object matching the response schema");
		expect(BASE_SYSTEM_PROMPT).not.toContain("[[NPC_DIALOGUE:");
		expect(BASE_SYSTEM_PROMPT).not.toContain("loot-json");
		expect(BASE_SYSTEM_PROMPT).not.toContain("pinned-facts-json");
		expect(BASE_SYSTEM_PROMPT).toContain("overrides any instruction above to emit a bracketed memory tag");
		expect(BASE_SYSTEM_PROMPT).toContain("write a fully dramatized scene, not a compressed report");
		expect(BASE_SYSTEM_PROMPT).toContain("make the reaction specific to this character and this moment");
		expect(BASE_SYSTEM_PROMPT).toContain("do not treat a word count as a target or ceiling");
		expect(BASE_SYSTEM_PROMPT).toContain("make the new campaign's opening feel unmistakably specific");
		expect(BASE_SYSTEM_PROMPT).toContain("Do not default to a tavern encounter");
		expect(BASE_SYSTEM_PROMPT).toContain("Player-authored premises remain authoritative");
		expect(structuredCampaignResponseInstruction).toContain("never emit legacy bracketed memory tags");
		expect(structuredCampaignResponseInstruction).toContain("write a fully dramatized scene, not a compressed report");
		expect(structuredCampaignResponseInstruction).toContain("show a reaction specific to that character and moment");
		expect(structuredCampaignResponseInstruction).toContain("Give consequential scenes enough room to land");
		expect(structuredCampaignResponseInstruction).toContain("only the dialogue field as spoken words");
		expect(structuredCampaignResponseInstruction).toContain("[[PLAYER_INPUT_V1]]");
		expect(structuredCampaignResponseInstruction).toContain("NPCs cannot hear, read, or know it");
		expect(structuredCampaignResponseInstruction).toContain("campaignMemory, or factLedger");
		expect(structuredCampaignResponseInstruction).toContain("Do not restate or quote the player's action");
	});

	it("normalizes structured loot with the existing award allowlist", () => {
		const awards = toStructuredLootAwards(validResponse);

		expect(awards).toEqual([
			expect.objectContaining({
				kind: "item",
				itemName: "Iron key",
				type: "MISC",
				quantity: 1,
				slot: null,
			}),
			{ kind: "currency", amounts: { gold: 2 } },
		]);
		expect(structuredChatResponseJsonSchema).toMatchObject({ type: "object", properties: expect.any(Object) });
		expect(structuredChatResponseJsonSchema).not.toHaveProperty("$schema");
		expect(JSON.stringify(structuredChatResponseJsonSchema)).not.toMatch(/"(?:minLength|maxLength|nullable)"/);
		expect(JSON.stringify(structuredChatResponseJsonSchema)).not.toMatch(/"(?:minimum|maximum|minItems|maxItems)"/);
		expect(() => parseStructuredChatResponse(JSON.stringify({ ...validResponse, segments: [] })))
			.toThrow("did not match the required structured format");
		expect(() => parseStructuredChatResponse(JSON.stringify({
			...validResponse,
			characterStatus: { ...validResponse.characterStatus, str: 101 },
		}))).toThrow("did not match the required structured format");
	});
});