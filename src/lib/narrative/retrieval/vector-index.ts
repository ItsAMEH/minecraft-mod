// src/lib/narrative/retrieval/vector-index.ts
/** Stage 3 assumption: the hashing embedder is a deterministic development fixture, not a substitute for a semantic embedding model. */

/** Converts text to a fixed-dimensional embedding. */
export interface Embedder {
	/** @param text Text to embed. @returns A vector with exactly `dim` components. */
	embed(text: string): Promise<Float32Array>;
	/** Number of components in each embedding vector. */
	readonly dim: number;
	/** Stable provider model identifier when the embedder exposes one. */
	readonly modelId?: string;
}

/** Result from nearest-neighbor search in the in-memory vector index. */
export interface VectorSearchResult {
	id: string;
	score: number;
}

/** Default embedding size for deterministic local hashing. */
export const HASHING_EMBEDDER_DEFAULT_DIM = 128;
/** FNV-1a offset basis used by the deterministic local embedder. */
const FNV_OFFSET_BASIS = 2_166_136_261;
/** FNV-1a prime used by the deterministic local embedder. */
const FNV_PRIME = 16_777_619;
/** Minimum valid result count after flooring the requested limit. */
const MIN_RESULT_COUNT = 0;

/**
 * Deterministic text hashing for tests and development only; this is not a semantic model.
 */
export class HashingEmbedder implements Embedder {
	readonly dim: number;

	/**
	 * Creates a deterministic hashing embedder.
	 * @param dim Output vector dimension.
	 * @throws RangeError unless `dim` is a positive safe integer.
	 */
	constructor(dim = HASHING_EMBEDDER_DEFAULT_DIM) {
		if (!Number.isSafeInteger(dim) || dim < 1) {
			throw new RangeError("dim must be a positive safe integer");
		}
		this.dim = dim;
	}

	/**
	 * Maps normalized word tokens into a unit-length signed hash vector.
	 * @param text Source text.
	 * @returns A deterministic Float32Array of length `dim`.
	 */
	async embed(text: string): Promise<Float32Array> {
		const vector = new Float32Array(this.dim);
		const tokens = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
		for (const token of tokens) {
			let hash = FNV_OFFSET_BASIS;
			for (const character of token) {
				hash ^= character.codePointAt(0) ?? 0;
				hash = Math.imul(hash, FNV_PRIME) >>> 0;
			}
			const bucket = hash % this.dim;
			const polarity = (hash & 1) === 0 ? 1 : -1;
			vector[bucket] += polarity;
		}

		let squaredNorm = 0;
		for (const component of vector) {
			squaredNorm += component * component;
		}
		if (squaredNorm > 0) {
			const norm = Math.sqrt(squaredNorm);
			for (let index = 0; index < vector.length; index += 1) {
				vector[index] /= norm;
			}
		}
		return vector;
	}
}

/** Deterministic cosine-similarity index over in-memory vectors. */
export class InMemoryVectorIndex {
	readonly #vectors = new Map<string, Float32Array>();
	readonly #dim: number;

	/**
	 * Creates an index with a fixed vector dimension.
	 * @param dim Required component count for indexed and query vectors.
	 * @throws RangeError unless `dim` is a positive safe integer.
	 */
	constructor(dim: number) {
		if (!Number.isSafeInteger(dim) || dim < 1) {
			throw new RangeError("dim must be a positive safe integer");
		}
		this.#dim = dim;
	}

	/** @returns Number of indexed vectors. */
	get size(): number {
		return this.#vectors.size;
	}

	/**
	 * Adds or replaces a vector after copying its contents.
	 * @param id Document identifier.
	 * @param vector Embedding with the configured dimension.
	 * @throws RangeError for a dimension mismatch or non-finite component.
	 */
	add(id: string, vector: Float32Array): void {
		this.#validateVector(vector);
		this.#vectors.set(id, new Float32Array(vector));
	}

	/**
	 * Removes an indexed vector.
	 * @param id Document identifier.
	 * @returns Whether a vector was removed.
	 */
	remove(id: string): boolean {
		return this.#vectors.delete(id);
	}

	/**
	 * Searches by cosine similarity, breaking ties by identifier.
	 * @param query Query embedding.
	 * @param k Maximum number of results.
	 * @returns Nearest vectors sorted by descending cosine similarity.
	 * @throws RangeError for invalid dimensions, values, or result limits.
	 */
	search(query: Float32Array, k: number): VectorSearchResult[] {
		this.#validateVector(query);
		if (!Number.isFinite(k) || k < MIN_RESULT_COUNT) {
			throw new RangeError("k must be finite and non-negative");
		}
		const queryNorm = this.#norm(query);
		const results: VectorSearchResult[] = [];
		for (const [id, vector] of this.#vectors) {
			const vectorNorm = this.#norm(vector);
			let similarity = 0;
			if (queryNorm > 0 && vectorNorm > 0) {
				let dotProduct = 0;
				for (let index = 0; index < this.#dim; index += 1) {
					dotProduct += query[index] * vector[index];
				}
				similarity = dotProduct / (queryNorm * vectorNorm);
			}
			results.push({ id, score: similarity });
		}
		results.sort((a, b) => {
			if (a.score !== b.score) {
				return b.score - a.score;
			}
			return compareIds(a.id, b.id);
		});
		return results.slice(0, Math.floor(k));
	}

	/** Validates vector shape and numeric values. */
	#validateVector(vector: Float32Array): void {
		if (vector.length !== this.#dim) {
			throw new RangeError(`Vector dimension ${vector.length} does not match index dimension ${this.#dim}`);
		}
		for (const component of vector) {
			if (!Number.isFinite(component)) {
				throw new RangeError("Vector components must be finite");
			}
		}
	}

	/** Computes a vector's Euclidean norm. */
	#norm(vector: Float32Array): number {
		let squaredNorm = 0;
		for (const component of vector) {
			squaredNorm += component * component;
		}
		return Math.sqrt(squaredNorm);
	}
}

/** Compares document identifiers by code unit. */
function compareIds(a: string, b: string): number {
	if (a < b) {
		return -1;
	}
	if (a > b) {
		return 1;
	}
	return 0;
}