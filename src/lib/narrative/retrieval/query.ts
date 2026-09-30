// src/lib/narrative/retrieval/query.ts
/** Stage 3 assumption: retrieval timestamps are milliseconds (ms), and optional entity metadata is used only for reranking. */

/** Normalized information extracted from one player turn. */
export interface TurnQuery {
	actionText: string;
	entities: string[];
	location: string;
	timePhase: string;
	intent?: string;
}

/** Evidence record made available to retrieval and context packing. */
export interface RetrievedDoc {
	id: string;
	kind: "FACT" | "LEDGER" | "LORE";
	text: string;
	baseWeight: number;
	/** Source creation time measured in milliseconds (ms). */
	tick: number;
	/** Optional indexed entity names used by entity-aware reranking. */
	entities?: string[];
}

/** One document paired with a stage-specific retrieval score. */
export interface ScoredDoc {
	docId: string;
	doc: RetrievedDoc;
	score: number;
	/** Original reciprocal-rank-fusion score, retained through reranking. */
	rrfScore?: number;
}

/**
 * Builds a stable field-prefixed search string from a turn query.
 * @param query Parsed action, entity, location, phase, and optional intent fields.
 * @returns Fields concatenated in fixed order without locale-dependent processing.
 */
export function toSearchString(query: TurnQuery): string {
	const fields = [
		`action:${query.actionText}`,
		`entities:${query.entities.join(" ")}`,
		`location:${query.location}`,
		`phase:${query.timePhase}`,
	];
	if (query.intent !== undefined) {
		fields.push(`intent:${query.intent}`);
	}
	return fields.join(" ");
}