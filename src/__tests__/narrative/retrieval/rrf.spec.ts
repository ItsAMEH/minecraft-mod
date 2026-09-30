// src/__tests__/narrative/retrieval/rrf.spec.ts
import { describe, expect, it } from "vitest";
import { reciprocalRankFusion } from "@/lib/narrative/retrieval/rrf";
import type { RetrievedDoc, ScoredDoc } from "@/lib/narrative/retrieval/query";

/** Creates a scored evidence fixture. */
function scored(docId: string, score: number): ScoredDoc {
	const doc: RetrievedDoc = {
		id: docId,
		kind: "LORE",
		text: docId,
		baseWeight: 50,
		tick: 1000,
	};
	return { docId, doc, score };
}

describe("reciprocalRankFusion", () => {
	it("orders results deterministically when input lists are permuted", () => {
		const firstList = [scored("A", 9), scored("B", 8), scored("C", 7)];
		const secondList = [scored("B", 9), scored("C", 8), scored("A", 7)];
		const first = reciprocalRankFusion([firstList, secondList]);
		const permuted = reciprocalRankFusion([secondList, firstList]);

		expect(first.map((doc) => doc.docId)).toEqual(permuted.map((doc) => doc.docId));
		expect(first.map((doc) => doc.score)).toEqual(permuted.map((doc) => doc.score));
	});
});