// src/__tests__/narrative/persistence/repository.test.ts
import { describe, expect, it } from "vitest";
import type { NarrativeRepository, NarrativeWriteTransaction } from "@/lib/narrative/persistence/repository";

describe("NarrativeRepository contract", () => {
	it("allows persistence implementations to compose writes in a versioned callback", async () => {
		const writes: string[] = [];
		const writer: NarrativeWriteTransaction = {
			pinFacts: async () => { writes.push("facts"); },
			resolveFacts: async () => { writes.push("resolve"); },
			addLedgerEntry: async () => { writes.push("ledger"); },
			appendTurns: async () => { writes.push("turns"); },
			applyStatChanges: async () => { writes.push("stats"); },
			saveTurnResult: async () => { writes.push("result"); },
			savePacingState: async () => { writes.push("pacing"); },
			saveEventCooldown: async () => { writes.push("cooldown"); },
			saveGlobalEventCooldown: async () => { writes.push("global-cooldown"); },
		};
		const repository: NarrativeRepository = {
			loadSession: async () => null,
			saveTurnResult: async () => undefined,
			loadFacts: async () => [],
			loadLedger: async () => [],
			loadTurns: async () => [],
			loadEventCooldowns: async () => [],
			withVersion: async (_id, _version, operation) => operation(writer),
		};

		await repository.withVersion("SESSION", 0, async (transaction) => {
			await transaction.appendTurns("SESSION", []);
			await transaction.addLedgerEntry("SESSION", {
				timestampTick: 1,
				summary: "The party arrived.",
				involvedEntities: [],
				sourceFactIds: [],
				confidence: 1,
			});
		});

		expect(writes).toEqual(["turns", "ledger"]);
		expect(await repository.loadEventCooldowns("SESSION")).toEqual([]);
	});
});