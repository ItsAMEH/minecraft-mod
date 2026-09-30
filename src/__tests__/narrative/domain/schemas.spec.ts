// src/__tests__/narrative/domain/schemas.spec.ts
import { describe, expect, it } from "vitest";
import {
	continuumLedgerEntrySchema,
	pinnedFactSchema,
	turnRequestSchema,
} from "@/lib/narrative/domain/schemas";

/** Builds a valid fact fixture that individual schema tests can override. */
function makePinnedFact(): Record<string, unknown> {
	return {
		id: "GATE_SEALED",
		what: "The gate is sealed",
		who: ["Ari"],
		when: "at dusk",
		where: "the north gate",
		why: "the party secured it",
		priorityWeight: 50,
		permanent: false,
		createdTick: 12,
	};
}

describe("narrative domain schemas", () => {
	it("accepts a valid pinned fact and rejects malformed identifiers", () => {
		expect(pinnedFactSchema.safeParse(makePinnedFact()).success).toBe(true);
		expect(
			pinnedFactSchema.safeParse({ ...makePinnedFact(), id: "bad-id" }).success,
		).toBe(false);
	});

	it("rejects pinned-fact priority weights outside integer range 1 through 100", () => {
		for (const priorityWeight of [0, 101, 1.5]) {
			expect(
				pinnedFactSchema.safeParse({ ...makePinnedFact(), priorityWeight }).success,
			).toBe(false);
		}
	});

	it("rejects ledger summaries longer than 240 characters", () => {
		const entry = {
			timestampTick: 12,
			summary: "x".repeat(241),
			involvedEntities: [],
			sourceFactIds: [],
			confidence: 0.75,
		};

		expect(continuumLedgerEntrySchema.safeParse(entry).success).toBe(false);
	});

	it("validates and strictly limits the HTTP turn request shape", () => {
		expect(
			turnRequestSchema.safeParse({
				sessionId: "campaign-session",
				inputType: "WRITTEN_NARRATIVE",
				content: "I inspect the sealed gate.",
				tick: 12,
			}).success,
		).toBe(true);
		expect(
			turnRequestSchema.safeParse({
				sessionId: "campaign-session",
				inputType: "WRITTEN_NARRATIVE",
				content: " ",
				tick: 12,
			}).success,
		).toBe(false);
		expect(
			turnRequestSchema.safeParse({
				sessionId: "campaign-session",
				inputType: "WRITTEN_NARRATIVE",
				content: "Continue.",
				tick: 12,
				unexpected: true,
			}).success,
		).toBe(false);
	});

	it("accepts an optional scene context and rejects a malformed one", () => {
		expect(
			turnRequestSchema.safeParse({
				sessionId: "campaign-session",
				inputType: "WRITTEN_NARRATIVE",
				content: "Continue.",
				tick: 12,
			}).success,
		).toBe(true);
		expect(
			turnRequestSchema.safeParse({
				sessionId: "campaign-session",
				inputType: "WRITTEN_NARRATIVE",
				content: "Continue.",
				tick: 12,
				context: {
					tickSeconds: 1,
					rawTension: 0.4,
					entities: ["Ari"],
					location: "the north gate",
					timePhase: "dusk",
					tags: ["storm"],
				},
			}).success,
		).toBe(true);
		expect(
			turnRequestSchema.safeParse({
				sessionId: "campaign-session",
				inputType: "WRITTEN_NARRATIVE",
				content: "Continue.",
				tick: 12,
				context: {
					tickSeconds: 1,
					rawTension: 1.5,
					entities: ["Ari"],
					location: "the north gate",
					timePhase: "dusk",
					tags: ["storm"],
				},
			}).success,
		).toBe(false);
	});
});