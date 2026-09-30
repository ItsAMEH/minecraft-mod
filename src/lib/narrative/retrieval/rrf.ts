// src/lib/narrative/retrieval/rrf.ts
/** Stage 3 assumption: a document contributes at most once per ranked list, at its first one-based rank. */

import type { ScoredDoc } from "@/lib/narrative/retrieval/query";

/** Default rank-fusion smoothing constant. */
export const RRF_DEFAULT_K = 60;
/** Minimum accepted reciprocal-rank smoothing constant. */
const MIN_RRF_K = 0;

interface RankedDocument {
	document: ScoredDoc;
	ranks: number[];
}

/**
 * Fuses ranked retrieval lists using reciprocal rank.
 * @param lists Ranked result lists from independent retrieval methods.
 * @param k Non-negative rank smoothing constant.
 * @returns Fused documents sorted by score descending then document ID ascending.
 * @throws RangeError when `k` is not finite and non-negative.
 */
export function reciprocalRankFusion(
	lists: ScoredDoc[][],
	k = RRF_DEFAULT_K,
): ScoredDoc[] {
	if (!Number.isFinite(k) || k < MIN_RRF_K) {
		throw new RangeError("k must be finite and non-negative");
	}

	const rankedDocuments = new Map<string, RankedDocument>();
	for (const list of lists) {
		const seenInList = new Set<string>();
		for (let index = 0; index < list.length; index += 1) {
			const document = list[index];
			if (seenInList.has(document.docId)) {
				continue;
			}
			seenInList.add(document.docId);
			let rankedDocument = rankedDocuments.get(document.docId);
			if (rankedDocument === undefined) {
				rankedDocument = { document, ranks: [] };
				rankedDocuments.set(document.docId, rankedDocument);
			}
			rankedDocument.ranks.push(index + 1);
		}
	}

	const fused: ScoredDoc[] = [];
	for (const [docId, rankedDocument] of rankedDocuments) {
		const orderedRanks = [...rankedDocument.ranks].sort((a, b) => a - b);
		let fusedScore = 0;
		for (const rank of orderedRanks) {
			fusedScore += 1 / (k + rank);
		}
		fused.push({
			...rankedDocument.document,
			docId,
			score: fusedScore,
			rrfScore: fusedScore,
		});
	}

	fused.sort((a, b) => {
		if (a.score !== b.score) {
			return b.score - a.score;
		}
		return compareIds(a.docId, b.docId);
	});
	return fused;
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