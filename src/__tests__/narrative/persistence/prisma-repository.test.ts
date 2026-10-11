// src/__tests__/narrative/persistence/prisma-repository.test.ts
import { describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { PrismaNarrativeRepository } from "@/lib/narrative/persistence/prisma-repository";
import { createInitialPacingState } from "@/lib/narrative/pacing/state";

describe("PrismaNarrativeRepository", () => {
	it("maps session scalar fields and JSON world state", async () => {
		const fakePrisma = {
			narrativeSession: {
				findUnique: async () => ({
					id: "SESSION_A",
					ownerId: "USER_A",
					notoriety: 25,
					level: 4,
					ledgerVersion: 7,
					nextEventEligibleAtSeconds: 90,
					worldStateJson: "{\"health\":12}",
				}),
			},
		} as unknown as PrismaClient;
		const repository = new PrismaNarrativeRepository(fakePrisma);

		expect(await repository.loadSession("SESSION_A")).toEqual({
			id: "SESSION_A",
			ownerId: "USER_A",
			notoriety: 25,
			level: 4,
			ledgerVersion: 7,
			nextEventEligibleAtSeconds: 90,
			worldState: { health: 12 },
			pacing: createInitialPacingState(),
		});
	});

	it("maps a persisted ledger row's sourceFactIds back into a LedgerEntry", async () => {
		const fakePrisma = {
			ledgerEntryRow: {
				findMany: async () => [
					{
						timestampTick: 4,
						summary: "The gate opened.",
						involvedEntities: ["Ari"],
						sourceFactIds: ["GATE_OPENED"],
						confidence: 0.9,
					},
				],
			},
		} as unknown as PrismaClient;
		const repository = new PrismaNarrativeRepository(fakePrisma);

		expect(await repository.loadLedger("SESSION_A")).toEqual([
			{
				timestampTick: 4,
				summary: "The gate opened.",
				involvedEntities: ["Ari"],
				sourceFactIds: ["GATE_OPENED"],
				confidence: 0.9,
			},
		]);
	});

	it("persists a ledger entry's sourceFactIds through the versioned writer", async () => {
		const createCalls: unknown[] = [];
		const fakeTransaction = {
			narrativeSession: {
				findUnique: async () => ({ id: "SESSION_A", ledgerVersion: 0 }),
				updateMany: async () => ({ count: 1 }),
			},
			ledgerEntryRow: {
				create: async (args: unknown) => {
					createCalls.push(args);
				},
			},
		};
		const fakePrisma = {
			$transaction: async (fn: (transaction: unknown) => Promise<unknown>) => fn(fakeTransaction),
		} as unknown as PrismaClient;
		const repository = new PrismaNarrativeRepository(fakePrisma);

		await repository.withVersion("SESSION_A", 0, async (writer) => {
			await writer.addLedgerEntry("SESSION_A", {
				timestampTick: 4,
				summary: "The gate opened.",
				involvedEntities: ["Ari"],
				sourceFactIds: ["GATE_OPENED"],
				confidence: 0.9,
			});
		});

		expect(createCalls).toEqual([
			{
				data: {
					sessionId: "SESSION_A",
					timestampTick: 4,
					summary: "The gate opened.",
					involvedEntities: ["Ari"],
					sourceFactIds: ["GATE_OPENED"],
					confidence: 0.9,
				},
			},
		]);
	});

	it("persists the global event refractory deadline in the versioned transaction", async () => {
		const updateCalls: unknown[] = [];
		const fakeTransaction = {
			narrativeSession: {
				findUnique: async () => ({ id: "SESSION_A", ledgerVersion: 0 }),
				updateMany: async () => ({ count: 1 }),
				update: async (args: unknown) => {
					updateCalls.push(args);
				},
			},
		};
		const fakePrisma = {
			$transaction: async (fn: (transaction: unknown) => Promise<unknown>) => fn(fakeTransaction),
		} as unknown as PrismaClient;
		const repository = new PrismaNarrativeRepository(fakePrisma);

		await repository.withVersion("SESSION_A", 0, async (writer) => {
			await writer.saveGlobalEventCooldown("SESSION_A", 420);
		});

		expect(updateCalls).toEqual([
			{
				where: { id: "SESSION_A" },
				data: { nextEventEligibleAtSeconds: 420 },
			},
		]);
	});

	it("persists pacing JSON as plain data in the versioned transaction", async () => {
		const updateCalls: unknown[] = [];
		const fakeTransaction = {
			narrativeSession: {
				findUnique: async () => ({ id: "SESSION_A", ledgerVersion: 0 }),
				updateMany: async () => ({ count: 1 }),
				update: async (args: unknown) => {
					updateCalls.push(args);
				},
			},
		};
		const fakePrisma = {
			$transaction: async (fn: (transaction: unknown) => Promise<unknown>) => fn(fakeTransaction),
		} as unknown as PrismaClient;
		const repository = new PrismaNarrativeRepository(fakePrisma);
		const pacing = {
			...createInitialPacingState(),
			recentBeats: ["TRAVEL" as const],
			recentEntitySets: [["Ari"]],
		};

		await repository.withVersion("SESSION_A", 0, async (writer) => {
			await writer.savePacingState("SESSION_A", pacing);
		});

		expect(updateCalls).toEqual([
			{
				where: { id: "SESSION_A" },
				data: { pacingState: pacing },
			},
		]);
	});

	it("persists turn status and stat warnings as queryable columns", async () => {
		const updateCalls: unknown[] = [];
		const fakeTransaction = {
			turnRow: {
				findFirst: async () => ({ id: "TURN_A" }),
				update: async (args: unknown) => {
					updateCalls.push(args);
				},
			},
		};
		const fakePrisma = {
			$transaction: async (fn: (transaction: unknown) => Promise<unknown>) => fn(fakeTransaction),
		} as unknown as PrismaClient;
		const repository = new PrismaNarrativeRepository(fakePrisma);
		const result = {
			sessionId: "SESSION_A",
			narrativeText: "The action is rejected.",
			status: "ACTION_REJECTED" as const,
			refereeRejected: true,
			rejectionReason: ["Rejected"],
			statWarnings: ["health was locked"],
			statChanges: {},
			worldStateChanges: {},
			triggeredEvent: null,
			ledgerVersion: 1,
			createdAtMs: 100,
		};

		await repository.saveTurnResult("SESSION_A", result);

		expect(updateCalls).toEqual([
			{
				where: { id: "TURN_A" },
				data: {
					resultJson: JSON.stringify(result),
					status: "ACTION_REJECTED",
					statWarnings: ["health was locked"],
				},
			},
		]);
	});
});