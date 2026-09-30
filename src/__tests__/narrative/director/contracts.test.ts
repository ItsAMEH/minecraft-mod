// src/__tests__/narrative/director/contracts.test.ts
import { describe, expect, it } from "vitest";
import { copyPinnedFacts } from "@/lib/narrative/director/contracts";

describe("copyPinnedFacts", () => {
	it("copies mutable who arrays instead of exposing source arrays", () => {
		const originalWho = ["Ari"];
		const copies = copyPinnedFacts([{
			id: "FACT_A",
			what: "A fact",
			who: originalWho,
			when: "now",
			where: "here",
			why: "test",
			priorityWeight: 1,
			permanent: false,
			createdTick: 0,
		}]);
		copies[0].who.push("Mira");

		expect(originalWho).toEqual(["Ari"]);
	});
});