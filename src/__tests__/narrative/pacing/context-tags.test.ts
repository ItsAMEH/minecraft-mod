import { describe, expect, it } from "vitest";
import { buildNarrativeContextTags } from "@/lib/narrative/pacing/context-tags";

describe("buildNarrativeContextTags", () => {
	it("uses the encounter state as the only combat signal", () => {
		expect(buildNarrativeContextTags([], "IN_COMBAT")).toEqual(["combat"]);
	});

	it("marks a named NPC response after the latest player action as dialogue", () => {
		expect(buildNarrativeContextTags([
			{ role: "user" },
			{ role: "ai" },
			{ role: "npc", speakerName: "Mira" },
			{ role: "ai" },
		], "OUT_OF_COMBAT")).toEqual(["dialogue"]);
	});

	it("does not infer dialogue from older NPC messages or unnamed speakers", () => {
		expect(buildNarrativeContextTags([
			{ role: "npc", speakerName: "Mira" },
			{ role: "user" },
			{ role: "ai" },
		], "OUT_OF_COMBAT")).toEqual([]);
		expect(buildNarrativeContextTags([
			{ role: "user" },
			{ role: "npc", speakerName: " " },
		], "OUT_OF_COMBAT")).toEqual([]);
	});

	it("keeps combat tagging strict even if the transcript contains NPC dialogue", () => {
		expect(buildNarrativeContextTags([
			{ role: "user" },
			{ role: "npc", speakerName: "Mira" },
		], "IN_COMBAT")).toEqual(["combat"]);
	});
});
