// src/lib/narrative/retrieval/embedding-cache.ts
/** Stage 1 assumption: embedding model identifiers are stable for the lifetime of this cache. */

import { createHash } from "node:crypto";

/** Default maximum number of content-addressed embeddings retained by the cache. */
export const DEFAULT_EMBEDDING_CACHE_MAX_ENTRIES = 5000;

/**
 * Shares in-flight and completed embeddings by model identifier and exact document text.
 */
export class EmbeddingCache {
	readonly #entries = new Map<string, Promise<Float32Array>>();
	readonly #maxEntries: number;
	readonly #modelId: string;

	/**
	 * Creates a bounded LRU embedding cache.
	 * @param modelId Stable provider model identifier.
	 * @param maxEntries Maximum cached embedding count.
	 * @throws RangeError when the model identifier or cache size is invalid.
	 */
	constructor(modelId: string, maxEntries = DEFAULT_EMBEDDING_CACHE_MAX_ENTRIES) {
		if (modelId.trim().length === 0) {
			throw new RangeError("modelId must not be empty");
		}
		if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
			throw new RangeError("maxEntries must be a positive safe integer");
		}
		this.#modelId = modelId;
		this.#maxEntries = maxEntries;
	}

	/** @returns Number of cached or in-flight embeddings. */
	get size(): number {
		return this.#entries.size;
	}

	/**
	 * Returns a shared cached embedding or computes and stores one.
	 * @param text Exact content to embed.
	 * @param compute Embedding provider callback.
	 * @returns A defensive copy of the embedding.
	 */
	async getOrCompute(
		text: string,
		compute: (text: string) => Promise<Float32Array>,
	): Promise<Float32Array> {
		const digest = createHash("sha256").update(text, "utf8").digest("hex");
		const key = `${this.#modelId}:${digest}`;
		const cached = this.#entries.get(key);
		if (cached !== undefined) {
			this.#entries.delete(key);
			this.#entries.set(key, cached);
			return new Float32Array(await cached);
		}

		const pending = compute(text);
		this.#entries.set(key, pending);
		this.#evictOldest();
		try {
			return new Float32Array(await pending);
		} catch (error) {
			if (this.#entries.get(key) === pending) {
				this.#entries.delete(key);
			}
			throw error;
		}
	}

	/** Removes least-recently-used entries until the configured bound is restored. */
	#evictOldest(): void {
		while (this.#entries.size > this.#maxEntries) {
			const oldestKey = this.#entries.keys().next().value;
			if (oldestKey === undefined) {
				return;
			}
			this.#entries.delete(oldestKey);
		}
	}
}
