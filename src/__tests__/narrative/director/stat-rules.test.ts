// src/__tests__/narrative/director/stat-rules.test.ts
import { describe, expect, it } from "vitest";
import { MapStatRuleSet } from "@/lib/narrative/director/stat-rules";

describe("MapStatRuleSet", () => {
	it("returns independent rule copies and omits unknown stats", () => {
		const rules = new MapStatRuleSet({ hp: { min: 0, max: 20, locked: false, integer: true } });
		const rule = rules.get("hp");
		if (!rule) {
			throw new Error("Expected hp rule");
		}
		rule.max = 999;

		expect(rules.get("hp")?.max).toBe(20);
		expect(rules.get("missing")).toBeUndefined();
	});

	it("rejects invalid server-owned ranges", () => {
		expect(() => new MapStatRuleSet({ hp: { min: 20, max: 0, locked: false } })).toThrow(RangeError);
	});
});