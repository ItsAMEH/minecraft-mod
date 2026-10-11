// src/__tests__/narrative/director/transaction.test.ts
import { describe, expect, it } from "vitest";
import {
	ContinuityLedger,
	LedgerVersionConflictError,
} from "@/lib/narrative/ledger/continuity-ledger";
import { GptTokenizerCounter } from "@/lib/narrative/retrieval/tokenizer";
import { NarrativeTransaction, StaleStateError } from "@/lib/narrative/director/transaction";
import type { NarrativeRepository, NarrativeWriteTransaction } from "@/lib/narrative/persistence/repository";

/** Serial compare-and-swap repository used to exercise concurrent commits. */
class VersionRepository implements NarrativeRepository {
	#version = 0;
	#tail: Promise<void> = Promise.resolve();
	#persisted = 0;

	get persisted(): number {
		return this.#persisted;
	}

	async loadSession(): Promise<null> {
		return null;
	}

	async saveTurnResult(): Promise<void> {}

	async loadFacts(): Promise<[]> {
		return [];
	}

	async loadLedger(): Promise<[]> {
		return [];
	}

	async loadTurns(): Promise<[]> {
		return [];
	}

	async loadEventCooldowns(): Promise<[]> {
		return [];
	}

	withVersion<Result>(
		_id: string,
		expectedVersion: number,
		operation: (transaction: NarrativeWriteTransaction) => Promise<Result>,
	): Promise<Result> {
		const result = this.#tail.then(async () => {
			if (this.#version !== expectedVersion) {
				throw new StaleStateError();
			}
			const writer: NarrativeWriteTransaction = {
				pinFacts: async () => undefined,
				resolveFacts: async () => undefined,
				addLedgerEntry: async () => undefined,
				appendTurns: async () => undefined,
				applyStatChanges: async () => undefined,
				saveTurnResult: async () => undefined,
				savePacingState: async () => undefined,
				saveEventCooldown: async () => undefined,
				saveGlobalEventCooldown: async () => undefined,
			};
			const operationResult = await operation(writer);
			this.#version += 1;
			this.#persisted += 1;
			return operationResult;
		});
		this.#tail = result.then(() => undefined, () => undefined);
		return result;
	}
}

describe("NarrativeTransaction", () => {
	it("rejects stale snapshots before persistence", async () => {
		const ledger = new ContinuityLedger({ tokenCounter: new GptTokenizerCounter(), now: () => 0 });
		const repository = new VersionRepository();
		const transaction = new NarrativeTransaction({
			sessionId: "S",
			beginVersion: ledger.version(),
			ledger,
			repository,
			batch: { factsToPin: [], resolvedFactIds: [], ledgerEntries: [], turns: [] },
			persist: async () => undefined,
		});
		await ledger.pinFact({
			id: "FACT",
			what: "Fact",
			who: [],
			when: "now",
			where: "here",
			why: "test",
			priorityWeight: 10,
			permanent: false,
			createdTick: 0,
		});

		await expect(ledger.commit(transaction)).rejects.toBeInstanceOf(StaleStateError);
		expect(repository.persisted).toBe(0);
	});

	it("allows exactly one concurrent commit for one version", async () => {
		const ledger = new ContinuityLedger({ tokenCounter: new GptTokenizerCounter(), now: () => 0 });
		const repository = new VersionRepository();
		const createTransaction = (): NarrativeTransaction => new NarrativeTransaction({
			sessionId: "S",
			beginVersion: ledger.version(),
			ledger,
			repository,
			batch: { factsToPin: [], resolvedFactIds: [], ledgerEntries: [], turns: [] },
			persist: async () => undefined,
		});
		const transactions = [createTransaction(), createTransaction()];
		const results = await Promise.allSettled(transactions.map((transaction) => ledger.commit(transaction)));

		expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
		expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
		expect(repository.persisted).toBe(1);
		expect(ledger.version()).toBe(1);
	});

	it("reserves mutations during persistence without holding the ledger mutex", async () => {
		const ledger = new ContinuityLedger({ tokenCounter: new GptTokenizerCounter(), now: () => 0 });
		const repository = new VersionRepository();
		let releasePersistence: (() => void) | undefined;
		const persistenceGate = new Promise<void>((resolve) => {
			releasePersistence = resolve;
		});
		const transaction = new NarrativeTransaction({
			sessionId: "S",
			beginVersion: ledger.version(),
			ledger,
			repository,
			batch: { factsToPin: [], resolvedFactIds: [], ledgerEntries: [], turns: [] },
			persist: async () => persistenceGate,
		});
		const commitPromise = ledger.commit(transaction);
		await Promise.resolve();
		const competingMutation = ledger.pinFact({
			id: "COMPETING",
			what: "Competing mutation",
			who: [],
			when: "now",
			where: "here",
			why: "race test",
			priorityWeight: 1,
			permanent: false,
			createdTick: 0,
		});

		await expect(competingMutation).rejects.toBeInstanceOf(LedgerVersionConflictError);
		const release = releasePersistence;
		if (!release) {
			throw new Error("Persistence gate was not initialized");
		}
		release();
		expect(await commitPromise).toBe(1);
		expect(ledger.version()).toBe(1);
	});

	it("rejects an invalid staged turn before any repository write", async () => {
		const ledger = new ContinuityLedger({ tokenCounter: new GptTokenizerCounter(), now: () => 0 });
		const repository = new VersionRepository();
		expect(() => new NarrativeTransaction({
			sessionId: "S",
			beginVersion: ledger.version(),
			ledger,
			repository,
			batch: {
				factsToPin: [],
				resolvedFactIds: [],
				ledgerEntries: [],
				turns: [{ role: "player", content: "invalid", tick: 0, tokenEstimate: -1 }],
			},
			persist: async () => undefined,
		})).toThrow(RangeError);
		expect(repository.persisted).toBe(0);
		expect(ledger.version()).toBe(0);
	});
});