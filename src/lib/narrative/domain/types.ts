// src/lib/narrative/domain/types.ts
/** Stage 1 assumption: ticks are integral campaign steps, while tokenEstimate is measured in tokens. */

/** Supported player input forms. */
export type InputType = "WRITTEN_NARRATIVE" | "SELECTION_CHOICE";

/** A durable fact explicitly pinned to the campaign's world state. */
export interface PinnedFact {
	id: string;
	what: string;
	who: string[];
	when: string;
	where: string;
	why: string;
	priorityWeight: number;
	permanent: boolean;
	/** Campaign tick when the fact was created. */
	createdTick: number;
	supersedesId?: string;
}

/** A summarized event in campaign continuity. */
export interface LedgerEntry {
	/** Campaign tick associated with the event. */
	timestampTick: number;
	summary: string;
	involvedEntities: string[];
	sourceFactIds: string[];
	/** Confidence is a unitless value from 0 through 1. */
	confidence: number;
}

/** One player or director message retained for a narrative turn. */
export interface TurnPayload {
	role: "player" | "director";
	content: string;
	/** Campaign tick associated with the payload. */
	tick: number;
	/** Estimated size of content, measured in tokens. */
	tokenEstimate: number;
}

/** A proposed operation on a named game statistic. */
export interface StatChange {
	stat: string;
	op: "NONE" | "ADD" | "SET" | "CLAMP";
	/** Value in the named statistic's units. */
	value: number;
	/** Lower bound in the named statistic's units. */
	min: number;
	/** Upper bound in the named statistic's units. */
	max: number;
}

/** Readonly fact representation returned by a continuity snapshot. */
export type SnapshotPinnedFact = Readonly<Omit<PinnedFact, "who">> & {
	readonly who: readonly string[];
};

/** Readonly ledger representation returned by a continuity snapshot. */
export type SnapshotLedgerEntry = Readonly<
	Omit<LedgerEntry, "involvedEntities" | "sourceFactIds">
> & {
	readonly involvedEntities: readonly string[];
	readonly sourceFactIds: readonly string[];
};

/** Deeply readonly copy of all public continuity-ledger state. */
export interface LedgerSnapshot {
	readonly version: number;
	readonly facts: readonly SnapshotPinnedFact[];
	readonly history: readonly SnapshotLedgerEntry[];
	readonly buffer: readonly Readonly<TurnPayload>[];
}

/** Error raised when mandatory context cannot fit the supplied token budget. */
export class ContextBudgetExceededError extends Error {
	/**
	 * Creates a context budget failure.
	 * @param message Explanation of which mandatory content exceeded the budget.
	 */
	constructor(message: string) {
		super(message);
		this.name = "ContextBudgetExceededError";
	}
}

/**
 * Produces a byte-stable textual representation of a pinned fact.
 * @param fact Fact to serialize.
 * @returns The exact `[FACT: ...]` context line with `who` sorted by code unit.
 */
export function serializePinnedFact(fact: PinnedFact): string {
	const sortedWho = [...fact.who].sort(compareStrings);
	return `[FACT: ${fact.id}] WHAT: ${fact.what} | WHO: ${sortedWho.join(",")} | WHEN: ${fact.when} | WHERE: ${fact.where} | WHY: ${fact.why}`;
}

/**
 * Orders facts by descending priority and then ascending identifier.
 * @param a First fact to compare.
 * @param b Second fact to compare.
 * @returns A negative number when `a` sorts first, positive when `b` sorts first, or zero when equal.
 */
export function comparePinnedFacts(a: PinnedFact, b: PinnedFact): number {
	if (a.priorityWeight !== b.priorityWeight) {
		return b.priorityWeight - a.priorityWeight;
	}
	return compareStrings(a.id, b.id);
}

/** Compares strings by UTF-16 code units without locale-dependent behavior. */
function compareStrings(a: string, b: string): number {
	if (a < b) {
		return -1;
	}
	if (a > b) {
		return 1;
	}
	return 0;
}