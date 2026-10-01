// src/lib/narrative/director/contracts.ts
/** Stage 5 assumptions: campaign ticks are non-negative integer steps; turn duration is supplied in seconds (s). */

import type { InputType, PinnedFact, StatChange } from "@/lib/narrative/domain/types";
import type { DynamicEvent } from "@/lib/narrative/events/registry";

/** Validated player input consumed by the director. */
export interface PlayerInput {
	sessionId: string;
	type: InputType;
	rawText: string;
	tick: number;
}

/** Scene-local information used to construct retrieval and adjudication context. */
export interface NarrativeContext {
	tickSeconds: number;
	/** Normalized tension sample in [0, 1]. */
	rawTension: number;
	entities: string[];
	location: string;
	timePhase: string;
	tags: string[];
}

/** Campaign state supplied to dynamic-event rules by an external narration pipeline. */
export interface DynamicEventEvaluationContext {
	/** Current party level used by minimum-level event predicates; omitted to use the NarrativeSession level. */
	level?: number;
	/** Active fact IDs surfaced by the caller's current RAG retrieval. */
	activeFactIds?: string[];
}

/** Final public result from one director turn. */
export interface TurnResult {
	sessionId: string;
	narrativeText: string;
	refereeRejected: boolean;
	rejectionReason: string[];
	statChanges: Record<string, number>;
	worldStateChanges: Record<string, unknown>;
	triggeredEvent: DynamicEvent | null;
	ledgerVersion: number;
	createdAtMs: number;
}

/** A staged, validated stat update with the resulting absolute value. */
export interface ResolvedStatChange {
	stat: string;
	change: StatChange;
	value: number;
}

/** Context returned by the repository when a session is loaded. */
export interface NarrativeSessionState {
	id: string;
	ownerId: string;
	notoriety: number;
	level: number;
	ledgerVersion: number;
	nextEventEligibleAtSeconds: number;
	worldState: Record<string, unknown>;
}

/** Creates a defensive copy of pinned-fact mutable fields. */
export function copyPinnedFacts(facts: readonly PinnedFact[]): PinnedFact[] {
	return facts.map((fact) => ({ ...fact, who: [...fact.who] }));
}