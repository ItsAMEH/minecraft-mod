import "server-only";
/** BM25/semantic retrieval over a campaign's older transcript, reusing the narrative RAG primitives to surface relevant history the windowed chat context otherwise excludes. */
import { Bm25Index } from "@/lib/narrative/retrieval/bm25-index";
import { InMemoryVectorIndex, type Embedder } from "@/lib/narrative/retrieval/vector-index";
import { reciprocalRankFusion } from "@/lib/narrative/retrieval/rrf";
import { HeuristicReranker } from "@/lib/narrative/retrieval/reranker";
import type { RetrievedDoc, ScoredDoc, TurnQuery } from "@/lib/narrative/retrieval/query";
import { createGeminiEmbedder } from "@/lib/narrative/llm/provider";

/** Maximum candidate documents considered before fusion and reranking. */
export const RETRIEVAL_CANDIDATE_LIMIT = 50;
/** Maximum excerpts returned for prompt injection. */
export const RETRIEVAL_RESULT_LIMIT = 6;
/** Embedding dimension used for this lightweight retrieval pass. */
export const RETRIEVAL_EMBED_DIMENSION = 128;

/** Minimal transcript row needed to build a retrieval document. */
export interface RetrievableMessage {
	id: string;
	content: string;
	speakerName?: string | null;
	timestamp: Date;
}

/** Injectable dependencies for embedding; omit `embedder` to derive one from `apiKey` at call time. */
export interface RetrievalOptions {
	apiKey?: string;
	embedder?: Embedder;
}

/** Builds a text-search document from one transcript row. */
function toDocument(message: RetrievableMessage): RetrievedDoc {
	return {
		id: message.id,
		kind: "LEDGER",
		text: message.speakerName ? `NPC ${message.speakerName}: ${message.content}` : message.content,
		baseWeight: 50,
		tick: message.timestamp.getTime(),
	};
}

/**
 * Ranks older campaign messages by relevance to the current player action.
 * @param candidates Older transcript rows outside the recently-included context window.
 * @param currentActionText Current player or system action text used as the retrieval query.
 * @param options Optional injected embedder for tests, or an API key to derive one.
 * @returns Up to `RETRIEVAL_RESULT_LIMIT` excerpt strings ordered by relevance, or an empty array when nothing qualifies.
 * @sideEffects Calls the Gemini embeddings API once per candidate and once for the query, unless an embedder is injected or omitted.
 */
export async function retrieveRelevantHistory(
	candidates: readonly RetrievableMessage[],
	currentActionText: string,
	options: RetrievalOptions = {},
): Promise<string[]> {
	const query = currentActionText.trim();
	if (candidates.length === 0 || query.length === 0) {
		return [];
	}

	const bm25 = new Bm25Index();
	const documents = new Map<string, RetrievedDoc>();
	for (const candidate of candidates) {
		const document = toDocument(candidate);
		documents.set(document.id, document);
		bm25.add(document);
	}
	const lexicalResults = bm25.search(query, RETRIEVAL_CANDIDATE_LIMIT);

	let vectorResults: ScoredDoc[] = [];
	const embedder = options.embedder ?? (options.apiKey ? createGeminiEmbedder(options.apiKey, RETRIEVAL_EMBED_DIMENSION) : undefined);
	if (embedder) {
		try {
			const index = new InMemoryVectorIndex(embedder.dim);
			const entries = [...documents.entries()];
			const embeddings = await Promise.all(entries.map(([, document]) => embedder.embed(document.text)));
			entries.forEach(([id], position) => index.add(id, embeddings[position]));
			const queryEmbedding = await embedder.embed(query);
			vectorResults = index
				.search(queryEmbedding, RETRIEVAL_CANDIDATE_LIMIT)
				.filter((result) => result.score > 0)
				.flatMap((result) => {
					const document = documents.get(result.id);
					return document ? [{ docId: result.id, doc: document, score: result.score }] : [];
				});
		} catch (error) {
			// Semantic retrieval is a best-effort enhancement; lexical-only results still surface relevant history.
			console.warn("Semantic history retrieval unavailable; falling back to lexical-only ranking.", error);
		}
	}

	const fused = reciprocalRankFusion([lexicalResults, vectorResults]);
	const turnQuery: TurnQuery = { actionText: query, entities: [], location: "", timePhase: "" };
	const reranked = await new HeuristicReranker(() => Date.now()).rerank(turnQuery, fused);
	return reranked.slice(0, RETRIEVAL_RESULT_LIMIT).map((result) => result.doc.text);
}

/** Maximum excerpts returned from persisted-fact retrieval for prompt injection. */
export const FACT_RETRIEVAL_RESULT_LIMIT = 8;

/** Unresolved structured fact row available for retrieval, with its embedding computed once at creation time. */
export interface RetrievableFact {
	id: string;
	what: string;
	who: readonly string[];
	whenLabel: string;
	whereLabel: string;
	why: string;
	createdAt: Date;
	embedding: readonly number[] | null;
}

/** Builds a text-search document and prose summary from one persisted fact row. */
function toFactDocument(fact: RetrievableFact): RetrievedDoc {
	const who = fact.who.length > 0 ? fact.who.join(", ") : "unspecified";
	const what = fact.what.trim().replace(/[.!?]+$/u, "");
	return {
		id: fact.id,
		kind: "FACT",
		text: `${what}. Who: ${who}. When: ${fact.whenLabel}. Where: ${fact.whereLabel}. Why: ${fact.why}.`,
		baseWeight: 60,
		tick: fact.createdAt.getTime(),
		entities: fact.who.length > 0 ? [...fact.who] : undefined,
	};
}

/**
 * Ranks unresolved, permanently-stored campaign facts by relevance to the current action.
 * Unlike `retrieveRelevantHistory`, this considers the full unbounded fact set and reuses each
 * fact's embedding computed once at creation time, only embedding the current query.
 * @param facts Unresolved facts for the campaign (never time-windowed; callers may still cap an extreme count defensively).
 * @param currentActionText Current player or system action text used as the retrieval query.
 * @param options Optional injected embedder for tests, or an API key to derive one for the query only.
 * @returns Up to `FACT_RETRIEVAL_RESULT_LIMIT` excerpts tagged with `[[FACT:id]]` so the model can cite/resolve them later.
 * @sideEffects Calls the Gemini embeddings API once for the query, unless an embedder is injected or omitted.
 */
export async function retrieveRelevantFacts(
	facts: readonly RetrievableFact[],
	currentActionText: string,
	options: RetrievalOptions = {},
): Promise<string[]> {
	const query = currentActionText.trim();
	if (facts.length === 0 || query.length === 0) {
		return [];
	}

	const bm25 = new Bm25Index();
	const documents = new Map<string, RetrievedDoc>();
	for (const fact of facts) {
		const document = toFactDocument(fact);
		documents.set(document.id, document);
		bm25.add(document);
	}
	const lexicalResults = bm25.search(query, RETRIEVAL_CANDIDATE_LIMIT);

	let vectorResults: ScoredDoc[] = [];
	const embedder = options.embedder ?? (options.apiKey ? createGeminiEmbedder(options.apiKey, RETRIEVAL_EMBED_DIMENSION) : undefined);
	if (embedder) {
		try {
			const index = new InMemoryVectorIndex(embedder.dim);
			for (const fact of facts) {
				if (fact.embedding && fact.embedding.length === embedder.dim) {
					index.add(fact.id, Float32Array.from(fact.embedding));
				}
			}
			const queryEmbedding = await embedder.embed(query);
			vectorResults = index
				.search(queryEmbedding, RETRIEVAL_CANDIDATE_LIMIT)
				.filter((result) => result.score > 0)
				.flatMap((result) => {
					const document = documents.get(result.id);
					return document ? [{ docId: result.id, doc: document, score: result.score }] : [];
				});
		} catch (error) {
			// Semantic retrieval is a best-effort enhancement; lexical-only results still surface relevant facts.
			console.warn("Semantic fact retrieval unavailable; falling back to lexical-only ranking.", error);
		}
	}

	const fused = reciprocalRankFusion([lexicalResults, vectorResults]);
	const turnQuery: TurnQuery = { actionText: query, entities: [], location: "", timePhase: "" };
	const reranked = await new HeuristicReranker(() => Date.now()).rerank(turnQuery, fused);
	return reranked.slice(0, FACT_RETRIEVAL_RESULT_LIMIT).map((result) => `[[FACT:${result.docId}]] ${result.doc.text}`);
}
