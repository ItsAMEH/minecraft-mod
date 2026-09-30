import { describe, expect, it } from "vitest";
import { ContinuityLedger } from "@/lib/memory/ContinuityLedger";
import { FactRepository } from "@/lib/memory/FactRepository";
import { LedgerEntry } from "@/lib/memory/LedgerEntry";
import { PinnedFact } from "@/lib/memory/PinnedFact";

/**
 * Creates a minimally populated fact for isolated behavior tests.
 * @param id Identifier used in generated fixture fields.
 * @param options Optional markers, priority, permanence, and people.
 * @returns A fully initialized pinned fact.
 */
function createFact(
	id: string,
	options: {
		entityMarkers?: Iterable<string>;
		priorityWeight?: number;
		isPermanent?: boolean;
		who?: Iterable<string>;
	} = {},
): PinnedFact {
	return new PinnedFact({
		id,
		what: `What ${id}`,
		when: "today",
		where: "the keep",
		why: "continuity",
		...options,
	});
}

describe("FactRepository", () => {
	it("scores marker matches and excludes zero-overlap zero-weight facts", () => {
		const repository = new FactRepository();
		const fact = createFact("scored", {
			entityMarkers: ["hero", "keep"],
			priorityWeight: 7,
		});
		const comparison = createFact("comparison", {
			entityMarkers: ["hero"],
			priorityWeight: 56,
		});
		const excluded = createFact("excluded");
		repository.saveFact(fact);
		repository.saveFact(comparison);
		repository.saveFact(excluded);

		expect(repository.retrieveRelevantFacts(new Set(["hero", "keep"]), 10)).toEqual([
			fact,
			comparison,
		]);
		expect(repository.retrieveRelevantFacts(new Set(["hero"]), 10)).toEqual([
			comparison,
			fact,
		]);
		expect(repository.retrieveRelevantFacts(new Set(), 10)).toEqual([
			comparison,
			fact,
		]);
	});

	it("orders equal scores by identifier consistently across calls", () => {
		const repository = new FactRepository();
		const third = createFact("charlie", { entityMarkers: ["shared"] });
		const first = createFact("alpha", { entityMarkers: ["shared"] });
		const second = createFact("bravo", { entityMarkers: ["shared"] });
		repository.saveFact(third);
		repository.saveFact(first);
		repository.saveFact(second);

		const readIds = (): string[] =>
			repository.retrieveRelevantFacts(new Set(["shared"]), 3).map((fact) => fact.id);

		expect(readIds()).toEqual(["alpha", "bravo", "charlie"]);
		expect(readIds()).toEqual(["alpha", "bravo", "charlie"]);
	});
});

describe("ContinuityLedger", () => {
	it("retains exactly the newest 20 entries and 3 turn payloads", () => {
		const ledger = new ContinuityLedger(new FactRepository());
		for (let index = 0; index < 25; index += 1) {
			ledger.addLedgerEntry(new LedgerEntry({ timestamp: index, summary: `history-${index}` }));
		}
		for (let index = 0; index < 5; index += 1) {
			ledger.addTurnPayload(`turn-${index}`);
		}

		const lines = ledger.serializeToBoundedContext(new Set(), 10000).split("\n");
		const retainedHistory = lines.filter((line) => line.startsWith("[LEDGER @"));
		const retainedTurns = lines.filter((line) => line.startsWith("turn-"));
		expect(retainedHistory).toHaveLength(20);
		expect(retainedHistory[0]).toContain("history-5");
		expect(retainedHistory[19]).toContain("history-24");
		expect(retainedTurns).toEqual(["turn-2", "turn-3", "turn-4"]);
	});

	it("always includes permanent facts but budgets non-permanent facts", () => {
		const repository = new FactRepository();
		const permanent = createFact("permanent", {
			entityMarkers: ["active"],
			isPermanent: true,
		});
		const temporary = createFact("temporary", { entityMarkers: ["active"] });
		repository.saveFact(permanent);
		repository.saveFact(temporary);
		const ledger = new ContinuityLedger(repository);

		const context = ledger.serializeToBoundedContext(new Set(["active"]), 0);
		expect(context).toContain(permanent.toSerializedContext());
		expect(context).not.toContain(temporary.toSerializedContext());
	});
});

describe("PinnedFact", () => {
	it("does not expose mutable internal sets through getters", () => {
		const fact = createFact("immutable", { who: ["Ari"] });
		const originalContext = fact.toSerializedContext();
		const returnedWho = fact.who as Set<string>;
		returnedWho.add("Mira");

		expect(fact.toSerializedContext()).toBe(originalContext);
	});
});