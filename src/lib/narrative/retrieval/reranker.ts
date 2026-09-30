// src/lib/narrative/retrieval/reranker.ts
/** Stage 3 assumption: document entities are optional indexed metadata; the injected clock returns milliseconds (ms). */

import type { ScoredDoc, TurnQuery } from "@/lib/narrative/retrieval/query";

/** Entity-overlap contribution to the final reranking score. */
export const ENTITY_OVERLAP_COEFFICIENT = 0.30;
/** Recency contribution to the final reranking score. */
export const RECENCY_DECAY_COEFFICIENT = 0.20;
/** Base-weight contribution to the final reranking score. */
export const BASE_WEIGHT_COEFFICIENT = 0.10;
/** Number of milliseconds (ms) in the recency decay scale. */
export const RECENCY_DECAY_MILLISECONDS = 1000;
/** Base value in the recency decay denominator. */
const RECENCY_DENOMINATOR_BASE = 1;
/** Base-weight normalization scale. */
const BASE_WEIGHT_NORMALIZATION = 100;

/** Async slot for a future cross-encoder reranker. */
export interface Reranker {
	/** @returns Documents reranked by relevance to the turn query. */
	rerank(query: TurnQuery, docs: ScoredDoc[]): Promise<ScoredDoc[]>;
}

/**
 * Deterministic lightweight reranker and drop-in slot for a cross-encoder.
 */
export class HeuristicReranker implements Reranker {
	readonly #now: () => number;

	/**
	 * Creates a reranker with an injected clock.
	 * @param now Source of current Unix time in milliseconds (ms).
	 * @throws TypeError when the clock is not callable.
	 */
	constructor(now: () => number) {
		if (typeof now !== "function") {
			throw new TypeError("An injected millisecond clock is required");
		}
		this.#now = now;
	}

	/**
	 * Applies entity overlap, recency, and base-weight boosts to RRF scores.
	 * @param query Current structured turn query.
	 * @param docs Candidate documents with retrieval scores.
	 * @returns Scored documents sorted by final score then ID.
	 * @throws RangeError when injected time or document timestamps are invalid.
	 */
	async rerank(query: TurnQuery, docs: ScoredDoc[]): Promise<ScoredDoc[]> {
		const nowTick = this.#now();
		if (!Number.isFinite(nowTick)) {
			throw new RangeError("Injected clock must return a finite millisecond timestamp");
		}

		const reranked = docs.map((scoredDoc) => {
			if (!Number.isFinite(scoredDoc.doc.tick)) {
				throw new RangeError("Document tick must be a finite millisecond timestamp");
			}
			const overlap = this.#entityOverlap(query.entities, scoredDoc.doc.entities ?? []);
			const recencyDenominator =
				RECENCY_DENOMINATOR_BASE +
				(nowTick - scoredDoc.doc.tick) / RECENCY_DECAY_MILLISECONDS;
			if (recencyDenominator <= 0) {
				throw new RangeError("Document timestamp is outside the valid recency decay range");
			}
			const recencyDecay = RECENCY_DENOMINATOR_BASE / recencyDenominator;
			const rrfScore = scoredDoc.rrfScore ?? scoredDoc.score;
			const finalScore =
				rrfScore +
				ENTITY_OVERLAP_COEFFICIENT * overlap +
				RECENCY_DECAY_COEFFICIENT * recencyDecay +
				BASE_WEIGHT_COEFFICIENT *
					(scoredDoc.doc.baseWeight / BASE_WEIGHT_NORMALIZATION);
			return { ...scoredDoc, score: finalScore, rrfScore };
		});

		reranked.sort((a, b) => {
			if (a.score !== b.score) {
				return b.score - a.score;
			}
			return compareIds(a.docId, b.docId);
		});
		return reranked;
	}

	/** Computes normalized overlap between query and document entity names. */
	#entityOverlap(queryEntities: string[], documentEntities: string[]): number {
		const normalizedQueryEntities = new Set(queryEntities.map((entity) => entity.toLowerCase()));
		const normalizedDocumentEntities = new Set(
			documentEntities.map((entity) => entity.toLowerCase()),
		);
		let intersectionSize = 0;
		for (const entity of normalizedQueryEntities) {
			if (normalizedDocumentEntities.has(entity)) {
				intersectionSize += 1;
			}
		}
		return intersectionSize / Math.max(1, queryEntities.length);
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