// src/__tests__/narrative/domain/prompts.spec.ts
import { describe, expect, it } from "vitest";
import {
	REFEREE_SYSTEM_PROMPT,
	STORYTELLER_SYSTEM_PROMPT,
} from "@/lib/narrative/domain/prompts";

describe("narrative system prompts", () => {
	it("requires raw JSON and the complete referee response schema", () => {
		expect(REFEREE_SYSTEM_PROMPT).toContain("RAW JSON ONLY");
		expect(REFEREE_SYSTEM_PROMPT).toContain("no markdown fences");
		expect(REFEREE_SYSTEM_PROMPT).toContain("statChanges: Record<string");
		expect(REFEREE_SYSTEM_PROMPT).toContain("resolvedFactIds: string[]");
	});

	it("requires raw JSON and limits storyteller prose to under 220 words", () => {
		expect(STORYTELLER_SYSTEM_PROMPT).toContain("RAW JSON ONLY");
		expect(STORYTELLER_SYSTEM_PROMPT).toContain("under 220 words");
		expect(STORYTELLER_SYSTEM_PROMPT).toContain("worldStateChanges: Record<string, unknown>");
	});
});