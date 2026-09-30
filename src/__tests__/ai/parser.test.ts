// src/__tests__/ai/parser.test.ts
import { describe, expect, it } from "vitest";
import { stripInventoryLines } from "@/lib/ai/parser";

describe("stripInventoryLines", () => {
	it("removes unheaded inventory rows and appended currency while preserving narrative", () => {
		const response = [
			"Kaelen crosses his massive arms, watching you expectantly.",
			"How do you approach your new masterwork blade?",
			"Steel Longsword x1 [condition: untracked; durability: untracked] (stowed)",
			"Worn Traveler's Cloak x1 (equipped)",
			"Traveler's Leather Doublet x1 (equipped)",
			"Iron Dagger x1 [condition: new; durability: 100/100] (equipped) Currency: 3 sp, 9 cp (250 gp paid to Kaelen)",
		].join("\n");

		const cleaned = stripInventoryLines(response);

		expect(cleaned).toContain("Kaelen crosses his massive arms");
		expect(cleaned).toContain("How do you approach your new masterwork blade?");
		expect(cleaned).not.toMatch(/Longsword|Cloak|Doublet|Dagger|Currency:|\bsp\b|\bcp\b/iu);
	});

	it("removes explicit inventory and currency fields but leaves unrelated prose", () => {
		const response = [
			"The merchant asks what you plan to buy.",
			"Inventory: Iron Dagger x1",
			"Currency: 3 sp, 9 cp",
			"You may inspect the shop before deciding.",
		].join("\n");

		const cleaned = stripInventoryLines(response);

		expect(cleaned).toBe("The merchant asks what you plan to buy.\nYou may inspect the shop before deciding.");
	});
});
