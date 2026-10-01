// src/__tests__/ai/persistFacts.test.ts
import { describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { embedCampaignFacts, persistCampaignFacts } from "@/lib/ai/persistFacts";
import type { ParsedFact } from "@/lib/ai/facts";

const sampleFact: ParsedFact = {
	what: "Captain Voss hid the gate key in the well",
	who: ["Captain Voss"],
	whenLabel: "before the party arrived",
	whereLabel: "the courtyard well",
	why: "to keep it from bandits",
	permanent: false,
};

describe("embedCampaignFacts", () => {
	it("returns null embeddings without calling any provider when no API key is given", async () => {
		const result = await embedCampaignFacts([sampleFact], undefined);

		expect(result).toEqual([{ fact: sampleFact, embedding: null }]);
	});

	it("returns an empty array for no facts", async () => {
		expect(await embedCampaignFacts([], "test-key")).toEqual([]);
	});
});

describe("persistCampaignFacts", () => {
	it("creates rows for new facts and marks resolved IDs without deleting anything", async () => {
		const created: unknown[] = [];
		const updateManyArgs: unknown[] = [];
		const fakeTransaction = {
			campaignFact: {
				create: async ({ data }: { data: unknown }) => {
					created.push(data);
					return data;
				},
				updateMany: async (args: unknown) => {
					updateManyArgs.push(args);
					return { count: 1 };
				},
			},
		} as unknown as Prisma.TransactionClient;

		await persistCampaignFacts(
			fakeTransaction,
			"CAMPAIGN_A",
			[{ fact: sampleFact, embedding: [0.1, 0.2] }],
			["OLD_FACT_1"],
		);

		expect(created).toEqual([
			{
				campaignId: "CAMPAIGN_A",
				what: sampleFact.what,
				who: sampleFact.who,
				whenLabel: sampleFact.whenLabel,
				whereLabel: sampleFact.whereLabel,
				why: sampleFact.why,
				permanent: sampleFact.permanent,
				embedding: [0.1, 0.2],
			},
		]);
		expect(updateManyArgs).toEqual([
			{
				where: { id: { in: ["OLD_FACT_1"] }, campaignId: "CAMPAIGN_A", resolvedAt: null },
				data: { resolvedAt: expect.any(Date) },
			},
		]);
	});

	it("does nothing when there are no new or resolved facts", async () => {
		const fakeTransaction = {
			campaignFact: {
				create: async () => { throw new Error("should not be called"); },
				updateMany: async () => { throw new Error("should not be called"); },
			},
		} as unknown as Prisma.TransactionClient;

		await expect(persistCampaignFacts(fakeTransaction, "CAMPAIGN_A", [], [])).resolves.toBeUndefined();
	});
});
