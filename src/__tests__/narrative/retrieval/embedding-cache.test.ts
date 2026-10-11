import { describe, expect, it } from "vitest";
import { EmbeddingCache } from "@/lib/narrative/retrieval/embedding-cache";
import { mapWithConcurrency } from "@/lib/narrative/retrieval/map-with-concurrency";

describe("EmbeddingCache", () => {
	it("shares the same in-flight computation and returns defensive copies", async () => {
		const cache = new EmbeddingCache("model-a");
		let calls = 0;
		let complete: ((embedding: Float32Array) => void) | undefined;
		const compute = async (): Promise<Float32Array> => {
			calls += 1;
			return new Promise((resolve) => {
				complete = resolve;
			});
		};

		const first = cache.getOrCompute("same text", compute);
		const second = cache.getOrCompute("same text", compute);
		expect(calls).toBe(1);
		complete?.(new Float32Array([1, 2]));

		const firstEmbedding = await first;
		const secondEmbedding = await second;
		firstEmbedding[0] = 9;
		expect([...secondEmbedding]).toEqual([1, 2]);
		expect(calls).toBe(1);
	});

	it("evicts failed computations so they can be retried", async () => {
		const cache = new EmbeddingCache("model-a");
		let calls = 0;

		await expect(cache.getOrCompute("retry", async () => {
			calls += 1;
			throw new Error("provider unavailable");
		})).rejects.toThrow("provider unavailable");
		await cache.getOrCompute("retry", async () => {
			calls += 1;
			return new Float32Array([3]);
		});

		expect(calls).toBe(2);
	});

	it("keeps the least-recently-used cache within its configured bound", async () => {
		const cache = new EmbeddingCache("model-a", 2);
		let calls = 0;
		const compute = async (): Promise<Float32Array> => {
			calls += 1;
			return new Float32Array([calls]);
		};

		await cache.getOrCompute("a", compute);
		await cache.getOrCompute("b", compute);
		await cache.getOrCompute("a", compute);
		await cache.getOrCompute("c", compute);
		await cache.getOrCompute("a", compute);
		await cache.getOrCompute("b", compute);

		expect(cache.size).toBe(2);
		expect(calls).toBe(4);
	});
});

describe("mapWithConcurrency", () => {
	it("preserves result order while respecting the concurrency limit", async () => {
		let active = 0;
		let maximumActive = 0;
		const results = await mapWithConcurrency([0, 1, 2, 3, 4], 2, async (value) => {
			active += 1;
			maximumActive = Math.max(maximumActive, active);
			await Promise.resolve();
			active -= 1;
			return value * 2;
		});

		expect(results).toEqual([0, 2, 4, 6, 8]);
		expect(maximumActive).toBeLessThanOrEqual(2);
	});
});
