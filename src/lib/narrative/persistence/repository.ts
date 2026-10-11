// src/lib/narrative/persistence/repository.ts
/** Stage 5 assumption: repository transactions enforce compare-and-swap on the session ledgerVersion. */

import type {
	LedgerEntry,
	PinnedFact,
	TurnPayload,
} from "@/lib/narrative/domain/types";
import type { DynamicEvent } from "@/lib/narrative/events/registry";
import type { PacingState } from "@/lib/narrative/pacing/state";
import type {
	NarrativeSessionState,
	ResolvedStatChange,
	TurnResult,
} from "@/lib/narrative/director/contracts";

/** Persisted event readiness time, measured in seconds (s). */
export interface NarrativeCooldownState {
	eventId: string;
	readyAtSeconds: number;
}

/** Write operations available only inside a version-checked repository transaction. */
export interface NarrativeWriteTransaction {
	pinFacts(sessionId: string, facts: PinnedFact[]): Promise<void>;
	resolveFacts(sessionId: string, factIds: string[]): Promise<void>;
	addLedgerEntry(sessionId: string, entry: LedgerEntry): Promise<void>;
	appendTurns(sessionId: string, turns: TurnPayload[]): Promise<void>;
	applyStatChanges(sessionId: string, changes: ResolvedStatChange[]): Promise<void>;
	saveTurnResult(sessionId: string, result: TurnResult): Promise<void>;
	savePacingState(sessionId: string, state: PacingState): Promise<void>;
	saveEventCooldown(sessionId: string, event: DynamicEvent, readyAtSeconds: number): Promise<void>;
	saveGlobalEventCooldown(sessionId: string, readyAtSeconds: number): Promise<void>;
}

/** Persistence boundary for narrative sessions and optimistic turn commits. */
export interface NarrativeRepository {
	loadSession(id: string): Promise<NarrativeSessionState | null>;
	saveTurnResult(sessionId: string, result: TurnResult): Promise<void>;
	loadFacts(sessionId: string): Promise<PinnedFact[]>;
	loadLedger(sessionId: string): Promise<LedgerEntry[]>;
	loadTurns(sessionId: string): Promise<TurnPayload[]>;
	loadEventCooldowns(sessionId: string): Promise<NarrativeCooldownState[]>;
	withVersion<Result>(
		id: string,
		expectedVersion: number,
		operation: (transaction: NarrativeWriteTransaction) => Promise<Result>,
	): Promise<Result>;
}