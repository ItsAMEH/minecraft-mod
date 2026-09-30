import "server-only";

import { PinnedFact } from "@/lib/memory/PinnedFact";

/** Marker matches contribute a fixed amount to relevance ranking. */
const MARKER_MATCH_SCORE = 50;

/** A fact paired with its computed retrieval score. */
interface ScoredFact {
	fact: PinnedFact;
	score: number;
}

/** Synchronous in-memory fact lookup and deterministic relevance ranking. */
export class FactRepository {
	// This Map is a cache/test double only: serverless instances do not share memory, and the database remains the source of truth. A durable repository should expose an async interface and hydrate rows into PinnedFact instances; ContinuityLedger must not add await between reads and writes that assume the same snapshot.
	readonly #archive = new Map<string, PinnedFact>();

	/** @returns The number of archived facts. */
	get size(): number {
		return this.#archive.size;
	}

	/**
	 * Saves or replaces a fact by identifier.
	 * @param fact Fact to archive.
	 * @returns Nothing.
	 * @remarks Mutates the in-memory archive synchronously.
	 */
	saveFact(fact: PinnedFact): void {
		this.#archive.set(fact.id, fact);
	}

	/**
	 * Returns positive-scoring facts in deterministic relevance order.
	 * @param activeMarkers Markers present in the current turn.
	 * @param topN Maximum number of facts to return.
	 * @returns Relevant facts ordered by score and then identifier.
	 */
	retrieveRelevantFacts(activeMarkers: ReadonlySet<string>, topN: number): PinnedFact[] {
		const scored: ScoredFact[] = [];

		for (const fact of this.#archive.values()) {
			const score = this.#calculateRelevance(fact, activeMarkers);
			if (score > 0) {
				scored.push({ fact, score });
			}
		}

		// The identifier tie-breaker makes equal-score results independent of insertion order.
		scored.sort((left, right) => {
			if (left.score !== right.score) {
				return right.score - left.score;
			}
			if (left.fact.id < right.fact.id) {
				return -1;
			}
			if (left.fact.id > right.fact.id) {
				return 1;
			}
			return 0;
		});

		return scored.slice(0, Math.max(0, topN)).map((entry) => entry.fact);
	}

	/**
	 * Computes marker overlap and configured priority for a fact.
	 * @param fact Fact to score.
	 * @param activeMarkers Markers present in the current turn.
	 * @returns Total relevance score.
	 */
	#calculateRelevance(fact: PinnedFact, activeMarkers: ReadonlySet<string>): number {
		const combinedMarkers = fact.markerUnion();
		const intersection = new Set<string>();

		// This loop is equivalent to Java's retainAll while preserving the input sets.
		for (const marker of combinedMarkers) {
			if (activeMarkers.has(marker)) {
				intersection.add(marker);
			}
		}

		const matchCount = intersection.size;
		const markerWeightScore = matchCount * MARKER_MATCH_SCORE;
		const totalRelevance = markerWeightScore + fact.priorityWeight;
		return totalRelevance;
	}
}