// src/__tests__/narrative/retrieval/query.spec.ts
import { describe, expect, it } from "vitest";
import { toSearchString, type TurnQuery } from "@/lib/narrative/retrieval/query";

describe("toSearchString", () => {
	it("serializes query fields in a stable prefixed order", () => {
		const query: TurnQuery = {
			actionText: "open the gate",
			entities: ["Ari", "Mira"],
			location: "north keep",
			timePhase: "dusk",
			intent: "investigate",
		};

		expect(toSearchString(query)).toBe(
			"action:open the gate entities:Ari Mira location:north keep phase:dusk intent:investigate",
		);
	});

	it("omits an absent optional intent", () => {
		expect(
			toSearchString({ actionText: "wait", entities: [], location: "hall", timePhase: "night" }),
		).toBe("action:wait entities: location:hall phase:night");
	});
});