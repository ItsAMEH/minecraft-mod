// src/lib/narrative/retrieval/bm25-index.ts
/** Stage 3 assumption: lexical terms use Unicode letters/numbers, with no stopword list so domain terms are never silently discarded. */

import type { RetrievedDoc, ScoredDoc } from "@/lib/narrative/retrieval/query";

/** BM25 term-frequency saturation coefficient. */
export const BM25_K1 = 1.2;
/** BM25 document-length normalization coefficient. */
export const BM25_B = 0.75;
/** Half-count smoothing used in inverse document frequency. */
const BM25_IDF_SMOOTHING = 0.5;
/** Additive inverse-document-frequency smoothing term. */
const BM25_IDF_OFFSET = 1;
/** Additive denominator term in normalized term frequency. */
const BM25_TF_OFFSET = 1;
/** Minimum retained token length, measured in Unicode code points. */
const MIN_TERM_LENGTH = 2;
/** Minimum result count after flooring a requested result limit. */
const MIN_RESULT_COUNT = 0;
const nonAlphanumericPattern = /[^\p{L}\p{N}]+/u;

interface IndexedDocument {
	doc: RetrievedDoc;
	termFrequencies: Map<string, number>;
	length: number;
}

/** Tokenizes text without a stopword list, preserving all terms of length two or greater. */
function tokenize(text: string): string[] {
	return text
		.toLowerCase()
		.split(nonAlphanumericPattern)
		.filter((term) => Array.from(term).length >= MIN_TERM_LENGTH);
}

/** Copies retrieved metadata so callers cannot mutate the indexed document. */
function copyDocument(doc: RetrievedDoc): RetrievedDoc {
	return doc.entities === undefined ? { ...doc } : { ...doc, entities: [...doc.entities] };
}

/** Deterministic in-memory BM25 index with an inverted term-to-document map. */
export class Bm25Index {
	readonly #documents = new Map<string, IndexedDocument>();
	readonly #invertedIndex = new Map<string, Map<string, number>>();
	readonly #documentFrequency = new Map<string, number>();
	#totalDocumentLength = 0;

	/** @returns Mean indexed document length in retained terms, or zero when empty. */
	get avgDocLength(): number {
		if (this.#documents.size === 0) {
			return 0;
		}
		return this.#totalDocumentLength / this.#documents.size;
	}

	/** @returns Number of indexed documents. */
	get size(): number {
		return this.#documents.size;
	}

	/**
	 * Adds or replaces a document and updates all inverted-index statistics.
	 * @param doc Evidence document to index.
	 */
	add(doc: RetrievedDoc): void {
		this.remove(doc.id);
		const storedDoc = copyDocument(doc);
		const termFrequencies = new Map<string, number>();
		for (const term of tokenize(storedDoc.text)) {
			termFrequencies.set(term, (termFrequencies.get(term) ?? 0) + 1);
		}

		const indexedDocument: IndexedDocument = {
			doc: storedDoc,
			termFrequencies,
			length: [...termFrequencies.values()].reduce((sum, frequency) => sum + frequency, 0),
		};
		this.#documents.set(storedDoc.id, indexedDocument);
		this.#totalDocumentLength += indexedDocument.length;

		for (const [term, frequency] of termFrequencies) {
			let postings = this.#invertedIndex.get(term);
			if (postings === undefined) {
				postings = new Map<string, number>();
				this.#invertedIndex.set(term, postings);
			}
			postings.set(storedDoc.id, frequency);
			this.#documentFrequency.set(term, (this.#documentFrequency.get(term) ?? 0) + 1);
		}
	}

	/**
	 * Removes one document and updates its term postings.
	 * @param id Document identifier.
	 * @returns Whether an indexed document was removed.
	 */
	remove(id: string): boolean {
		const indexedDocument = this.#documents.get(id);
		if (indexedDocument === undefined) {
			return false;
		}

		this.#documents.delete(id);
		this.#totalDocumentLength -= indexedDocument.length;
		for (const term of indexedDocument.termFrequencies.keys()) {
			const postings = this.#invertedIndex.get(term);
			if (postings === undefined) {
				continue;
			}
			postings.delete(id);
			if (postings.size === 0) {
				this.#invertedIndex.delete(term);
				this.#documentFrequency.delete(term);
			} else {
				this.#documentFrequency.set(term, postings.size);
			}
		}
		return true;
	}

	/** Clears documents and all derived index statistics. */
	clear(): void {
		this.#documents.clear();
		this.#invertedIndex.clear();
		this.#documentFrequency.clear();
		this.#totalDocumentLength = 0;
	}

	/**
	 * Returns BM25-ranked documents for a free-text query.
	 * @param query Search text.
	 * @param k Maximum number of results.
	 * @returns Positive-scoring documents, ranked by score then ID.
	 * @throws RangeError when `k` is not finite and non-negative.
	 */
	search(query: string, k: number): ScoredDoc[] {
		if (!Number.isFinite(k) || k < MIN_RESULT_COUNT) {
			throw new RangeError("k must be finite and non-negative");
		}
		const resultLimit = Math.floor(k);
		if (resultLimit === MIN_RESULT_COUNT || this.#documents.size === 0) {
			return [];
		}

		const averageLength = this.avgDocLength;
		const scores = new Map<string, number>();
		for (const term of tokenize(query)) {
			const postings = this.#invertedIndex.get(term);
			if (postings === undefined) {
				continue;
			}
			const documentFrequency = this.#documentFrequency.get(term) ?? 0;
			const inverseDocumentFrequency = Math.log(
				BM25_IDF_OFFSET +
					(this.#documents.size - documentFrequency + BM25_IDF_SMOOTHING) /
						(documentFrequency + BM25_IDF_SMOOTHING),
			);

			for (const [docId, termFrequency] of postings) {
				const indexedDocument = this.#documents.get(docId);
				if (indexedDocument === undefined) {
					continue;
				}
				const lengthNormalization =
					1 - BM25_B + BM25_B * (indexedDocument.length / averageLength);
				const normalizedTermFrequency =
					(termFrequency * (BM25_K1 + BM25_TF_OFFSET)) /
					(termFrequency + BM25_K1 * lengthNormalization);
				const score = inverseDocumentFrequency * normalizedTermFrequency;
				scores.set(docId, (scores.get(docId) ?? 0) + score);
			}
		}

		const results: ScoredDoc[] = [];
		for (const [docId, score] of scores) {
			const indexedDocument = this.#documents.get(docId);
			if (indexedDocument !== undefined && score > 0) {
				results.push({ docId, doc: copyDocument(indexedDocument.doc), score });
			}
		}
		results.sort((a, b) => {
			if (a.score !== b.score) {
				return b.score - a.score;
			}
			return compareIds(a.docId, b.docId);
		});
		return results.slice(0, resultLimit);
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