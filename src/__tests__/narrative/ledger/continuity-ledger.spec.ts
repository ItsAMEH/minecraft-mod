// src/__tests__/narrative/ledger/continuity-ledger.spec.ts
import { describe, expect, it } from "vitest";
import type { PinnedFact, TurnPayload } from "@/lib/narrative/domain/types";
import { ContinuityLedger } from "@/lib/narrative/ledger/continuity-ledger";
import type { TokenCounter } from "@/lib/narrative/retrieval/tokenizer";

/** Simple deterministic counter used to isolate ledger behavior. */
const tokenCounter: TokenCounter = {
	name: "test-word-counter",
	count: (text) => text.split(/\s+/u).filter(Boolean).length,
};

/** Builds a fact fixture for repository behavior tests. */
function makeFact(id: string, what = id): PinnedFact {
	return {
		id,
		what,
		who: ["Ari"],
		when: "now",
		where: "the keep",
		why: "test",
		priorityWeight: 10,
		permanent: false,
		createdTick: 1,
	};
}

/** Builds a turn fixture for buffer behavior tests. */
function makeTurn(content: string, tick: number, role: TurnPayload["role"] = "player"): TurnPayload {
	return { role, content, tick, tokenEstimate: -1 };
}

/** Reads the summaries retained in a snapshot. */
function summaries(entries: readonly { summary: string }[]): string[] {
	return entries.map((entry) => entry.summary);
}

describe("ContinuityLedger", () => {
	it("enforces history and buffer capacities below, at, and above their limits", async () => {
		const ledger = new ContinuityLedger({
			tokenCounter,
			historyCapacity: 2,
			bufferCapacity: 2,
			now: () => 10,
		});

		await ledger.addLedgerEntry("one", [], 0.5);
		expect(ledger.snapshot().history).toHaveLength(1);
		await ledger.addLedgerEntry("two", [], 0.5);
		expect(ledger.snapshot().history).toHaveLength(2);
		await ledger.addLedgerEntry("three", [], 0.5);
		expect(summaries(ledger.snapshot().history)).toEqual(["two", "three"]);

		await ledger.appendTurn(makeTurn("one", 1));
		await ledger.appendTurn(makeTurn("two", 2));
		expect(ledger.snapshot().buffer).toHaveLength(2);
		await ledger.appendTurn(makeTurn("three", 3));
		expect(ledger.snapshot().buffer.map((payload) => payload.content)).toEqual([
			"two",
			"three",
		]);
		expect(ledger.snapshot().buffer[1].tokenEstimate).toBe(1);
	});

	it("supports zero capacity for both bounded collections", async () => {
		const ledger = new ContinuityLedger({
			tokenCounter,
			historyCapacity: 0,
			bufferCapacity: 0,
			now: () => 0,
		});

		await ledger.addLedgerEntry("discarded", [], 1);
		await ledger.appendTurn(makeTurn("discarded", 0));
		expect(ledger.snapshot().history).toHaveLength(0);
		expect(ledger.snapshot().buffer).toHaveLength(0);
	});

	it("evicts the lowest-scored history entry using recency and shared entities", async () => {
		const ledger = new ContinuityLedger({
			tokenCounter,
			historyCapacity: 2,
			now: () => 50,
		});

		await ledger.addLedgerEntry("shared-a", ["party"], 0);
		await ledger.addLedgerEntry("shared-b", ["party"], 0);
		await ledger.addLedgerEntry("unshared-low", [], 0.1);

		expect(summaries(ledger.snapshot().history)).toEqual(["shared-a", "shared-b"]);
	});

	it("evicts an older entry when confidence and entity overlap are equal", async () => {
		let currentTick = 0;
		const ledger = new ContinuityLedger({
			tokenCounter,
			historyCapacity: 2,
			now: () => currentTick,
		});

		await ledger.addLedgerEntry("older", ["party"], 1);
		currentTick = 9;
		await ledger.addLedgerEntry("recent", ["party"], 1);
		await ledger.addLedgerEntry("newest", ["party"], 1);

		expect(summaries(ledger.snapshot().history)).toEqual(["recent", "newest"]);
	});

	it("replaces same-ID facts with a supersedes link and resolves defensive copies", async () => {
		const ledger = new ContinuityLedger({ tokenCounter, now: () => 1 });
		await ledger.pinFact(makeFact("FACT_A", "old"));
		await ledger.pinFact(makeFact("FACT_A", "new"));

		const [resolved] = await ledger.resolveFacts(["FACT_A", "MISSING"]);
		expect(resolved.what).toBe("new");
		expect(resolved.supersedesId).toBe("FACT_A");
		resolved.who.push("Mutated");
		expect((await ledger.resolveFacts(["FACT_A"]))[0].who).toEqual(["Ari"]);
		expect(await ledger.resolveFacts(["MISSING"])).toEqual([]);
	});

	it("makes unknown unpins no-ops and deep-freezes independent snapshots", async () => {
		const ledger = new ContinuityLedger({ tokenCounter, now: () => 4 });
		await ledger.pinFact(makeFact("FACT_B"));
		await ledger.addLedgerEntry("arrival", ["Ari"], 0.9);
		await ledger.appendTurn(makeTurn("Hello", 4));
		const version = ledger.version();
		await ledger.unpinFact("UNKNOWN");
		const snapshot = ledger.snapshot();

		expect(ledger.version()).toBe(version);
		expect(Object.isFrozen(snapshot)).toBe(true);
		expect(Object.isFrozen(snapshot.facts)).toBe(true);
		expect(Object.isFrozen(snapshot.facts[0])).toBe(true);
		expect(Object.isFrozen(snapshot.facts[0].who)).toBe(true);
		expect(Object.isFrozen(snapshot.history[0].involvedEntities)).toBe(true);
		expect(Object.isFrozen(snapshot.buffer[0])).toBe(true);
	});

	it("serializes concurrent mutations in invocation order", async () => {
		const ledger = new ContinuityLedger({
			tokenCounter,
			historyCapacity: 3,
			now: () => 1,
		});
		await Promise.all([
			ledger.addLedgerEntry("first", [], 1),
			ledger.addLedgerEntry("second", [], 1),
			ledger.addLedgerEntry("third", [], 1),
			ledger.addLedgerEntry("fourth", [], 1),
		]);

		expect(summaries(ledger.snapshot().history)).toEqual(["second", "third", "fourth"]);
		expect(ledger.version()).toBe(4);
	});
});