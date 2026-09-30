// src/__tests__/narrative/domain/types.spec.ts
import { describe, expect, it } from "vitest";
import {
	ContextBudgetExceededError,
	comparePinnedFacts,
	serializePinnedFact,
	type PinnedFact,
} from "@/lib/narrative/domain/types";

/** Builds the smallest domain fact needed for deterministic ordering tests. */
function makeFact(id: string, priorityWeight: number): PinnedFact {
	return {
		id,
		what: "The gate is sealed",
		who: ["Mira", "Ari", "Bryn"],
		when: "at dusk",
		where: "the north gate",
		why: "the party secured it",
		priorityWeight,
		permanent: false,
		createdTick: 12,
	};
}

describe("narrative domain types", () => {
	it("defines a named mandatory-context budget error", () => {
		const error = new ContextBudgetExceededError("permanent context is too large");

		expect(error).toBeInstanceOf(Error);
		expect(error.name).toBe("ContextBudgetExceededError");
	});

	it("serializes who in byte-stable ascending order without mutating the input", () => {
		const first = makeFact("GATE_SEALED", 50);
		const second = { ...first, who: ["Bryn", "Mira", "Ari"] };
		const expected =
			"[FACT: GATE_SEALED] WHAT: The gate is sealed | WHO: Ari,Bryn,Mira | WHEN: at dusk | WHERE: the north gate | WHY: the party secured it";

		expect(serializePinnedFact(first)).toBe(expected);
		expect(serializePinnedFact(second)).toBe(expected);
		expect(first.who).toEqual(["Mira", "Ari", "Bryn"]);
	});

	it("sorts priority descending and breaks ties by identifier ascending", () => {
		const facts = [
			makeFact("ZULU", 90),
			makeFact("BETA", 100),
			makeFact("ALPHA", 100),
		];

		expect(facts.sort(comparePinnedFacts).map((fact) => fact.id)).toEqual([
			"ALPHA",
			"BETA",
			"ZULU",
		]);
	});
});