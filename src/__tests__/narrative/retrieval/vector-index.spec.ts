// src/__tests__/narrative/retrieval/vector-index.spec.ts
import { describe, expect, it } from "vitest";
import {
	HashingEmbedder,
	InMemoryVectorIndex,
} from "@/lib/narrative/retrieval/vector-index";

describe("narrative vector retrieval", () => {
	it("creates stable deterministic hash embeddings across instances", async () => {
		const first = new HashingEmbedder(32);
		const second = new HashingEmbedder(32);

		expect(Array.from(await first.embed("ancient gate opens"))).toEqual(
			Array.from(await second.embed("ancient gate opens")),
		);
	});

	it("ranks by cosine similarity and rejects dimension mismatches", () => {
		const index = new InMemoryVectorIndex(3);
		index.add("MATCH", new Float32Array([1, 0, 0]));
		index.add("ORTHOGONAL", new Float32Array([0, 1, 0]));

		expect(index.search(new Float32Array([1, 0, 0]), 2)[0]).toEqual({
			id: "MATCH",
			score: 1,
		});
		expect(() => index.add("BAD", new Float32Array([1, 0]))).toThrow(RangeError);
		expect(() => index.search(new Float32Array([1, 0]), 1)).toThrow(RangeError);
	});
});