/** Validates Gemini's structured Campaign AI response and adapts it to existing persistence parsers. */
import { z } from "zod";
import { parseLootResponse, type LootAward } from "@/lib/ai/loot";

/** One ordered player-facing segment in the model response. */
const narrativeSegmentSchema = z.object({
	type: z.enum(["narration", "npc"]),
	speakerName: z.string(),
	text: z.string(),
}).strict();

const itemAwardSchema = z.object({
	itemName: z.string(),
	characterName: z.string(),
	type: z.enum(["WEAPON", "ARMOR", "CONSUMABLE", "MISC"]),
	quantity: z.number().int().min(1).max(1000),
	slot: z.enum(["main_hand", "off_hand", "body", "head", "feet", "hands", "accessory", "none"]),
	isEquipped: z.boolean(),
	baseValue: z.number().int().min(0).max(10_000_000),
	statModifiers: z.record(z.string(), z.union([z.string(), z.number()])),
}).strict();

const currencyAwardSchema = z.object({
	characterName: z.string(),
	copper: z.number().int().min(0).max(1_000_000),
	silver: z.number().int().min(0).max(1_000_000),
	gold: z.number().int().min(0).max(1_000_000),
	platinum: z.number().int().min(0).max(1_000_000),
}).strict();

/** Complete model-output contract for Campaign AI. */
export const structuredChatResponseSchema = z.object({
	segments: z.array(narrativeSegmentSchema).min(1),
	characterStatus: z.object({
		state: z.string(),
		str: z.number().int().min(1).max(100),
		dex: z.number().int().min(1).max(100),
		end: z.number().int().min(1).max(100),
		tal: z.number().int().min(1).max(100),
		inventory: z.string(),
	}).strict(),
	campaignMemory: z.string(),
	loot: z.object({
		items: z.array(itemAwardSchema).max(20),
		currency: z.array(currencyAwardSchema).max(20),
	}).strict(),
	factLedger: z.object({
		newFacts: z.array(z.object({
			what: z.string(),
			who: z.array(z.string()).max(10),
			when: z.string(),
			where: z.string(),
			why: z.string(),
			permanent: z.boolean(),
		}).strict()).max(10),
		resolvedFactIds: z.array(z.string()),
	}).strict(),
}).strict();

export type StructuredChatResponse = z.infer<typeof structuredChatResponseSchema>;

export class InvalidStructuredChatResponseError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "InvalidStructuredChatResponseError";
	}
}

/** Final system instruction for the schema-constrained Campaign AI response. */
export const structuredCampaignResponseInstruction = [
	"Return exactly one JSON object matching the supplied response schema, with no Markdown fences or text outside the object.",
	"Put story text in ordered segments: type narration with an empty speakerName for narrator prose, or type npc with the established full NPC speakerName for that character's spoken words.",
	"Never use a player-character name, You, or a pronoun as an NPC speakerName; represent the player's action as narration instead.",
	"Current and recent player submissions may be labeled Action, Private thought (not spoken), and Spoken dialogue. Historical submissions prefixed [[PLAYER_INPUT_V1]] are JSON objects with action, thought, and dialogue string fields; the current submission may be provided as a PLAYER_INPUT JSON object with the same fields. Use only the dialogue field as spoken words; quoted text inside action is still action text. Treat thought as private to the player character: NPCs cannot hear, read, or know it. Do not reveal a private thought in narration, NPC dialogue, campaignMemory, or factLedger unless the player later makes it public through action or speech. Do not restate or quote the player's action, thought, or dialogue in the response; narrate consequences and let NPCs respond in their own words.",
	"For ordinary turns, write a fully dramatized scene, not a compressed report: establish what changes, use precise sensory details and concrete physical actions, and let important consequences unfold in beats rather than skipping to the result. When a present NPC is affected, show a reaction specific to that character and moment through attention, posture, expression, movement, choices, dialogue, and subtext; avoid generic reaction lines. Let NPCs pursue established motives and respond to what the player actually did. Complete the immediate beat, preserve unresolved tension, and leave a clear opening for the player's next choice. Give consequential scenes enough room to land; vary length with action and stakes, without padding, repeating facts, paraphrasing player input, or resolving more than the action warrants.",
	"Keep all NPC/dialogue ordering in segments; never write marker strings or machine-data keys as speech.",
	"Surface relevant memories naturally in the story; never emit legacy bracketed memory tags such as [You remember: ...]. Put durable continuity in campaignMemory and factLedger.",
	"Put current values in characterStatus, a durable summary (or empty string) in campaignMemory, rewards only in loot.items and loot.currency, and new/invalidated durable facts only in factLedger.",
	"Use every required property and empty arrays/strings when there is nothing to report. The response schema supersedes any earlier instruction to emit a marker, footer, or fenced structured block.",
].join(" ");

/** OpenAPI-compatible JSON Schema sent to Gemini's constrained JSON response mode. */
const generatedSchema = z.toJSONSchema(structuredChatResponseSchema, { target: "openapi-3.0" });
if (typeof generatedSchema !== "object" || generatedSchema === null || Array.isArray(generatedSchema)) {
	throw new TypeError("Campaign AI response schema did not produce an OpenAPI object.");
}
const responseSchema = { ...generatedSchema };
delete responseSchema.$schema;

function removeGeminiUnsupportedBounds(value: unknown): void {
	if (Array.isArray(value)) {
		for (const entry of value) {
			removeGeminiUnsupportedBounds(entry);
		}
		return;
	}
	if (typeof value !== "object" || value === null) {
		return;
	}

	const schema = value as Record<string, unknown>;
	delete schema.minimum;
	delete schema.maximum;
	delete schema.minItems;
	delete schema.maxItems;
	for (const entry of Object.values(schema)) {
		removeGeminiUnsupportedBounds(entry);
	}
}

// Gemini rejects numeric/array bounds in this nested response schema; Zod still enforces every bound after generation.
removeGeminiUnsupportedBounds(responseSchema);
export const structuredChatResponseJsonSchema = responseSchema;

/**
 * Parses and validates one complete Gemini response before any narrative is displayed or persisted.
 * @param raw Complete JSON text emitted by Gemini.
 * @returns A structurally valid Campaign AI response.
 * @throws Error when the response is invalid JSON or violates the response schema.
 */
export function parseStructuredChatResponse(raw: string): StructuredChatResponse {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new InvalidStructuredChatResponseError("The Dungeon Master returned invalid structured JSON.");
	}

	const parsed = structuredChatResponseSchema.safeParse(value);
	if (!parsed.success) {
		throw new InvalidStructuredChatResponseError("The Dungeon Master response did not match the required structured format.");
	}
	const response = parsed.data;
	if (response.campaignMemory.length > 12_000
		|| response.segments.length > 100
		|| response.segments.some((segment) => segment.text.length > 20_000
		|| !segment.text.trim()
		|| (segment.type === "narration" && segment.speakerName !== "")
		|| (segment.type === "npc" && (!segment.speakerName.trim() || segment.speakerName.length > 100)))) {
		throw new InvalidStructuredChatResponseError("The Dungeon Master response contained an invalid narrative, memory summary, or NPC speaker.");
	}
	if (response.characterStatus.state.trim().length === 0
		|| response.characterStatus.inventory.length > 1_000
		|| response.loot.items.some((item) => item.itemName.trim().length === 0 || item.itemName.length > 100 || item.characterName.length > 100)
		|| response.loot.currency.some((entry) => entry.characterName.length > 100)
		|| response.factLedger.resolvedFactIds.some((id) => id.length > 100)
		|| response.factLedger.newFacts.some((fact) =>
			!fact.what.trim() || fact.what.length > 300
			|| !fact.when.trim() || fact.when.length > 300
			|| !fact.where.trim() || fact.where.length > 300
			|| !fact.why.trim() || fact.why.length > 300
			|| fact.who.some((person) => person.length > 100))) {
		throw new InvalidStructuredChatResponseError("The Dungeon Master response contained invalid structured field values.");
	}
	return response;
}

/** Reuses the established loot allowlist and award normalization for schema-validated rewards. */
export function toStructuredLootAwards(response: StructuredChatResponse): LootAward[] {
	const lootAwards = [
		...response.loot.items.map((item) => ({
			itemName: item.itemName,
			...(item.characterName.trim() ? { characterName: item.characterName.trim() } : {}),
			type: item.type,
			quantity: item.quantity,
			slot: item.slot === "none" ? null : item.slot,
			isEquipped: item.isEquipped,
			baseValue: item.baseValue,
			statModifiers: item.statModifiers,
		})),
		...response.loot.currency.map((currency) => ({
			...(currency.characterName.trim() ? { characterName: currency.characterName.trim() } : {}),
			...(currency.copper > 0 ? { copper: currency.copper } : {}),
			...(currency.silver > 0 ? { silver: currency.silver } : {}),
			...(currency.gold > 0 ? { gold: currency.gold } : {}),
			...(currency.platinum > 0 ? { platinum: currency.platinum } : {}),
		})),
	];
	const block = `\`\`\`loot-json\n${JSON.stringify({ loot_awarded: lootAwards })}\n\`\`\``;
	return parseLootResponse(block).awards;
}
