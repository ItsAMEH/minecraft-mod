// src/__tests__/narrative/retrieval/reranker.spec.ts
import { describe, expect, it } from "vitest";
import { HeuristicReranker } from "@/lib/narrative/retrieval/reranker";
import type { RetrievedDoc, ScoredDoc, TurnQuery } from "@/lib/narrative/retrieval/query";

/** Creates a scored document with configurable entity metadata. */
function scored(docId: string, entities: string[]): ScoredDoc {
	const doc: RetrievedDoc = {
		id: docId,
		kind: "FACT",
		text: docId,
		baseWeight: 50,
		tick: 900,
		entities,
	};
	return { docId, doc, score: 0.5, rrfScore: 0.5 };
}

describe("HeuristicReranker", () => {
	it("boosts documents whose entity metadata overlaps the turn query", async () => {
		const reranker = new HeuristicReranker(() => 1000);
		const query: TurnQuery = {
			actionText: "speak to Ari",
			entities: ["Ari"],
			location: "keep",
			timePhase: "dusk",
		};
		const results = await reranker.rerank(query, [scored("NO_MATCH", ["Mira"]), scored("MATCH", ["Ari"])]);

		expect(results[0].docId).toBe("MATCH");
		expect(results[0].score).toBeGreaterThan(results[1].score);
	});
});