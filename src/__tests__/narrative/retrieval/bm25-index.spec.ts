// src/__tests__/narrative/retrieval/bm25-index.spec.ts
import { describe, expect, it } from "vitest";
import { Bm25Index } from "@/lib/narrative/retrieval/bm25-index";
import type { RetrievedDoc } from "@/lib/narrative/retrieval/query";

/** Creates lexical corpus documents with stable retrieval metadata. */
function makeDoc(id: string, text: string): RetrievedDoc {
	return { id, kind: "LORE", text, baseWeight: 50, tick: 1000 };
}

describe("Bm25Index", () => {
	it("ranks the obviously relevant synthetic document first", () => {
		const index = new Bm25Index();
		index.add(makeDoc("LORE_CASTLE", "The ancient castle gate opens with a heavy iron key."));
		index.add(makeDoc("LORE_SHIP", "A fishing ship crosses the blue sea at dawn."));
		index.add(makeDoc("LORE_FOREST", "A quiet forest shelters foxes and old trees."));

		expect(index.search("ancient castle gate iron key", 3)[0].docId).toBe("LORE_CASTLE");
	});

	it("updates average length and postings when replacing, removing, and clearing", () => {
		const index = new Bm25Index();
		index.add(makeDoc("A", "silver key"));
		index.add(makeDoc("B", "silver key opens door"));
		expect(index.avgDocLength).toBe(3);
		index.add(makeDoc("A", "new seal"));
		expect(index.size).toBe(2);
		expect(index.search("silver", 5).map((result) => result.docId)).toEqual(["B"]);
		expect(index.remove("B")).toBe(true);
		expect(index.remove("missing")).toBe(false);
		index.clear();
		expect(index.size).toBe(0);
		expect(index.avgDocLength).toBe(0);
	});
});