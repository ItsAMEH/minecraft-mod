// src/__tests__/narrative/events/catalog.spec.ts
import { describe, expect, it } from "vitest";
import { DEFAULT_NARRATIVE_EVENTS } from "@/lib/narrative/events/catalog";

describe("DEFAULT_NARRATIVE_EVENTS", () => {
	it("has unique, positively weighted, validly-shaped entries registrable with EventRegistry", () => {
		const ids = DEFAULT_NARRATIVE_EVENTS.map((event) => event.id);

		expect(new Set(ids).size).toBe(ids.length);
		for (const event of DEFAULT_NARRATIVE_EVENTS) {
			expect(event.id.length).toBeGreaterThan(0);
			expect(Number.isSafeInteger(event.minLevel)).toBe(true);
			expect(event.minLevel).toBeGreaterThanOrEqual(0);
			expect([1, 2, 3, 4, 5]).toContain(event.baseIntensity);
			expect(event.weight).toBeGreaterThan(0);
			expect(event.cooldownSeconds).toBeGreaterThanOrEqual(0);
		}
	});
});
