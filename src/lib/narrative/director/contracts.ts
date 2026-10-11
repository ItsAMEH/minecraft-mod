// src/lib/narrative/director/contracts.ts
/** Stage 5 assumptions: campaign ticks are non-negative integer steps; turn duration is supplied in seconds (s). */

import type { InputType, PinnedFact, StatChange } from "@/lib/narrative/domain/types";
import type { DynamicEvent } from "@/lib/narrative/events/registry";
import type { Beat, BeatPermission } from "@/lib/narrative/pacing/beat";
import type { PacingPhase, PacingState } from "@/lib/narrative/pacing/state";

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
	/** Optional current-turn facts supplied by an external narration pipeline. */
	turnSignals?: {
		newFactWeights?: number[];
		resolvedFactWeights?: number[];
		actionRejected?: boolean;
	};
}

/** Outcome class of one director turn. */
export type TurnStatus = "OK" | "ACTION_REJECTED" | "MODEL_FAILED";

/** Final public result from one director turn. */
export interface TurnResult {
	sessionId: string;
	narrativeText: string;
	status: TurnStatus;
	/** Reasons for ACTION_REJECTED or MODEL_FAILED; empty when status is OK. */
	rejectionReason: string[];
	/** Rejected or ignored stat proposals on an otherwise valid turn. */
	statWarnings: string[];
	/** @deprecated Use status. Equals status !== "OK" to preserve old consumers. */
	refereeRejected: boolean;
	statChanges: Record<string, number>;
	worldStateChanges: Record<string, unknown>;
	triggeredEvent: DynamicEvent | null;
	ledgerVersion: number;
	createdAtMs: number;
	/** Non-player-facing retrieval degradation diagnostics. */
	retrievalWarnings?: string[];
	/** Non-player-facing explanation of pacing and event-gate decisions. */
	pacing?: {
		phase: PacingPhase;
		beat: Beat;
		permission: BeatPermission;
		reasons: string[];
		eventAction: "DELIVER" | "DEFER" | "NONE";
	};
}

/** External-path preview committed only after the campaign caller accepts its turn. */
export interface DynamicEventPreview {
	event: DynamicEvent | null;
	pacing: PacingState;
	action: "DELIVER" | "DEFER" | "NONE";
	ledgerVersion: number;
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
	pacing: PacingState;
}

/** Creates a defensive copy of pinned-fact mutable fields. */
export function copyPinnedFacts(facts: readonly PinnedFact[]): PinnedFact[] {
	return facts.map((fact) => ({ ...fact, who: [...fact.who] }));
}