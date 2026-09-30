// src/lib/narrative/ledger/continuity-ledger.ts
/**
 * Stage 2 assumptions: `now` supplies a non-negative campaign tick, and entity overlap counts unique entities shared by multiple retained entries.
 * The mutex protects only synchronous in-memory mutations; it is never held across I/O or another awaited operation.
 */

import {
	type LedgerEntry,
	type LedgerSnapshot,
	type PinnedFact,
	type SnapshotLedgerEntry,
	type SnapshotPinnedFact,
	type TurnPayload,
} from "@/lib/narrative/domain/types";
import type { TokenCounter } from "@/lib/narrative/retrieval/tokenizer";

/** Default retained continuity-history capacity, measured in entries. */
export const DEFAULT_HISTORY_CAPACITY = 64;
/** Default active-turn buffer capacity, measured in payloads. */
export const DEFAULT_BUFFER_CAPACITY = 5;
/** Additive entity-overlap weight applied to a ledger entry's eviction score. */
export const ENTITY_OVERLAP_SCORE_WEIGHT = 0.15;
/** One campaign tick added to the recency denominator to keep current entries finite. */
export const RECENCY_DENOMINATOR_BASE_TICKS = 1;

interface ContinuityLedgerOptions {
	tokenCounter: TokenCounter;
	historyCapacity?: number;
	bufferCapacity?: number;
	/** Returns the current campaign tick. */
	now: () => number;
}

/** Synchronous in-memory mutations applied together after durable persistence. */
export interface LedgerCommitBatch {
	factsToPin: PinnedFact[];
	resolvedFactIds: string[];
	ledgerEntries: LedgerEntry[];
	turns: TurnPayload[];
}

/** Optimistic-version mismatch raised before any ledger batch mutation. */
export class LedgerVersionConflictError extends Error {
	/** Creates the ledger conflict error. */
	constructor() {
		super("Continuity ledger version is stale");
		this.name = "LedgerVersionConflictError";
	}
}

/** Opaque token identifying one reserved optimistic commit. */
export type LedgerVersionReservation = symbol;

/** Serializes mutation callbacks in invocation order without asynchronous work inside the critical section. */
class AsyncMutex {
	#tail: Promise<void> = Promise.resolve();

	/**
	 * Queues one synchronous state mutation.
	 * @param operation In-memory operation that must run exclusively.
	 * @returns A promise for the operation result.
	 */
	runExclusive<Result>(operation: () => Result): Promise<Result> {
		const result = this.#tail.then(operation);
		this.#tail = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}
}

/** Copies a pinned fact and its mutable array fields. */
function clonePinnedFact(
	fact: Omit<PinnedFact, "who"> & { who: readonly string[] },
): PinnedFact {
	return {
		...fact,
		who: [...fact.who],
	};
}

/** Returns a deeply frozen copy of a pinned fact. */
function freezePinnedFact(fact: PinnedFact): SnapshotPinnedFact {
	const who = Object.freeze([...fact.who]);
	return Object.freeze({ ...fact, who });
}

/** Returns a deeply frozen copy of a ledger entry. */
function freezeLedgerEntry(entry: LedgerEntry): SnapshotLedgerEntry {
	const involvedEntities = Object.freeze([...entry.involvedEntities]);
	const sourceFactIds = Object.freeze([...entry.sourceFactIds]);
	return Object.freeze({ ...entry, involvedEntities, sourceFactIds });
}

/**
 * Stores campaign facts and bounded continuity state with serialized in-memory mutations.
 * Critical sections are synchronous and short; never hold the mutex across an await on I/O.
 */
export class ContinuityLedger {
	readonly #facts = new Map<string, PinnedFact>();
	readonly #history: LedgerEntry[] = [];
	readonly #buffer: TurnPayload[] = [];
	readonly #mutex = new AsyncMutex();
	readonly #tokenCounter: TokenCounter;
	readonly #historyCapacity: number;
	readonly #bufferCapacity: number;
	readonly #now: () => number;
	#version = 0;
	#activeReservation: LedgerVersionReservation | undefined;

	/**
	 * Creates a bounded ledger with injected token counting and campaign time.
	 * @param options Token counter, capacities, and current-campaign-tick function.
	 * @throws TypeError when dependencies are invalid.
	 * @throws RangeError when capacities are not non-negative integers.
	 */
	constructor({
		tokenCounter,
		historyCapacity = DEFAULT_HISTORY_CAPACITY,
		bufferCapacity = DEFAULT_BUFFER_CAPACITY,
		now,
	}: ContinuityLedgerOptions) {
		if (typeof tokenCounter?.count !== "function") {
			throw new TypeError("A token counter with a count function is required");
		}
		if (typeof now !== "function") {
			throw new TypeError("A campaign-tick function is required");
		}
		if (!Number.isSafeInteger(historyCapacity) || historyCapacity < 0) {
			throw new RangeError("historyCapacity must be a non-negative integer");
		}
		if (!Number.isSafeInteger(bufferCapacity) || bufferCapacity < 0) {
			throw new RangeError("bufferCapacity must be a non-negative integer");
		}

		this.#tokenCounter = tokenCounter;
		this.#historyCapacity = historyCapacity;
		this.#bufferCapacity = bufferCapacity;
		this.#now = now;
	}

	/** @returns The current mutation version. */
	version(): number {
		return this.#version;
	}

	/**
	 * Returns a deep-frozen copy of all current ledger state.
	 * @returns Immutable fact, history, buffer, and version snapshot.
	 */
	snapshot(): LedgerSnapshot {
		const facts = Object.freeze([...this.#facts.values()].map(freezePinnedFact));
		const history = Object.freeze(this.#history.map(freezeLedgerEntry));
		const buffer = Object.freeze(
			this.#buffer.map((payload) => Object.freeze({ ...payload })),
		);
		return Object.freeze({ version: this.#version, facts, history, buffer });
	}

	/**
	 * Hydrates an empty per-session ledger before serving requests.
	 * @param snapshot Persisted ledger state and optimistic version.
	 * @returns A promise fulfilled after initialization.
	 * @throws Error when called after the ledger has been mutated.
	 */
	hydrate(snapshot: LedgerSnapshot): Promise<void> {
		return this.#mutex.runExclusive(() => {
			this.#assertNoReservation();
			if (
				this.#version !== 0 ||
				this.#facts.size > 0 ||
				this.#history.length > 0 ||
				this.#buffer.length > 0
			) {
				throw new Error("Continuity ledger can only be hydrated once while empty");
			}
			for (const fact of snapshot.facts) {
				this.#facts.set(fact.id, clonePinnedFact(fact));
			}
			for (const entry of snapshot.history) {
				this.#history.push({
					...entry,
					involvedEntities: [...entry.involvedEntities],
					sourceFactIds: [...entry.sourceFactIds],
				});
			}
			for (const payload of snapshot.buffer) {
				this.#buffer.push({ ...payload });
			}
			this.#version = snapshot.version;
		});
	}

	/**
	 * Adds a fact or replaces the existing fact with the same ID.
	 * @param fact Fact to store.
	 * @returns A promise fulfilled after the synchronous mutation.
	 */
	pinFact(fact: PinnedFact): Promise<void> {
		const factCopy = clonePinnedFact(fact);
		return this.#mutex.runExclusive(() => {
			this.#assertNoReservation();
			const previous = this.#facts.get(factCopy.id);
			if (previous) {
				factCopy.supersedesId = previous.id;
			}
			this.#facts.set(factCopy.id, factCopy);
			this.#version += 1;
		});
	}

	/**
	 * Removes a fact if present; unknown identifiers are a no-op.
	 * @param id Fact identifier to remove.
	 * @returns A promise fulfilled after the synchronous mutation.
	 */
	unpinFact(id: string): Promise<void> {
		return this.#mutex.runExclusive(() => {
			this.#assertNoReservation();
			if (this.#facts.delete(id)) {
				this.#version += 1;
			}
		});
	}

	/**
	 * Resolves known fact identifiers in the caller's requested order.
	 * @param ids Fact identifiers to resolve.
	 * @returns Defensive copies of matching facts; unknown IDs are omitted.
	 */
	resolveFacts(ids: string[]): Promise<PinnedFact[]> {
		return this.#mutex.runExclusive(() => {
			const facts: PinnedFact[] = [];
			for (const id of ids) {
				const fact = this.#facts.get(id);
				if (fact) {
					facts.push(clonePinnedFact(fact));
				}
			}
			return facts;
		});
	}

	/**
	 * Adds a summarized event and evicts the lowest-scored history entry as needed.
	 * @param summary Event summary.
	 * @param entities Entities involved in the event.
	 * @param confidence Unitless confidence in [0, 1].
	 * @returns A promise fulfilled after insertion and any required eviction.
	 * @throws RangeError when confidence or the injected tick is invalid.
	 */
	addLedgerEntry(
		summary: string,
		entities: string[],
		confidence: number,
	): Promise<void> {
		if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
			throw new RangeError("confidence must be in [0, 1]");
		}
		const involvedEntities = [...new Set(entities)];

		return this.#mutex.runExclusive(() => {
			this.#assertNoReservation();
			const timestampTick = this.#readCurrentTick();
			const entry: LedgerEntry = {
				timestampTick,
				summary,
				involvedEntities,
				sourceFactIds: [],
				confidence,
			};
			this.#history.push(entry);
			while (this.#history.length > this.#historyCapacity) {
				const lowestScoreIndex = this.#findLowestScoreIndex(timestampTick);
				this.#history.splice(lowestScoreIndex, 1);
			}
			this.#version += 1;
		});
	}

	/**
	 * Appends a turn payload, replacing its token estimate with the injected counter's count.
	 * @param payload Turn data to append.
	 * @returns A promise fulfilled after insertion and capacity eviction.
	 */
	appendTurn(payload: TurnPayload): Promise<void> {
		const tokenEstimate = this.#tokenCounter.count(payload.content);
		if (!Number.isFinite(tokenEstimate) || tokenEstimate < 0) {
			throw new RangeError("token counter must return a finite non-negative count");
		}
		const payloadCopy: TurnPayload = { ...payload, tokenEstimate };

		return this.#mutex.runExclusive(() => {
			this.#assertNoReservation();
			this.#buffer.push(payloadCopy);
			while (this.#buffer.length > this.#bufferCapacity) {
				this.#buffer.shift();
			}
			this.#version += 1;
		});
	}

	/**
	 * Reserves an expected version in a short mutex section before durable I/O begins.
	 * @param expectedVersion Version captured when the turn snapshot was read.
	 * @returns Opaque token required for commitBatch or cancelReservation.
	 * @throws LedgerVersionConflictError when the version changed or is already reserved.
	 */
	reserveVersion(expectedVersion: number): Promise<LedgerVersionReservation> {
		return this.#mutex.runExclusive(() => {
			if (this.#version !== expectedVersion || this.#activeReservation !== undefined) {
				throw new LedgerVersionConflictError();
			}
			const reservation = Symbol("ledger-version-reservation");
			this.#activeReservation = reservation;
			return reservation;
		});
	}

	/** Releases a reservation when the durable transaction fails. */
	cancelReservation(reservation: LedgerVersionReservation): Promise<void> {
		return this.#mutex.runExclusive(() => {
			if (this.#activeReservation === reservation) {
				this.#activeReservation = undefined;
			}
		});
	}

	/**
	 * Applies a staged batch under the reservation in one short mutex section.
	 * @param expectedVersion Version captured before model and persistence work.
	 * @param batch In-memory writes corresponding to the already-persisted transaction.
	 * @param reservation Active token returned by reserveVersion.
	 * @returns The updated version.
	 * @throws LedgerVersionConflictError when the token or version is stale.
	 */
	commitBatch(
		expectedVersion: number,
		batch: LedgerCommitBatch,
		reservation: LedgerVersionReservation,
	): Promise<number> {
		return this.#mutex.runExclusive(() => {
			if (this.#version !== expectedVersion || this.#activeReservation !== reservation) {
				throw new LedgerVersionConflictError();
			}
			const preparedTurns = batch.turns.map((turn) => {
				if (!Number.isFinite(turn.tokenEstimate) || turn.tokenEstimate < 0) {
					throw new RangeError("turn tokenEstimate must be finite and non-negative");
				}
				return { ...turn };
			});
			for (const id of batch.resolvedFactIds) {
				this.#facts.delete(id);
			}
			for (const suppliedFact of batch.factsToPin) {
				const fact = clonePinnedFact(suppliedFact);
				const previous = this.#facts.get(fact.id);
				if (previous) {
					fact.supersedesId = previous.id;
				}
				this.#facts.set(fact.id, fact);
			}
			for (const entry of batch.ledgerEntries) {
				this.#history.push({
					...entry,
					involvedEntities: [...new Set(entry.involvedEntities)],
					sourceFactIds: [...new Set(entry.sourceFactIds)],
				});
				while (this.#history.length > this.#historyCapacity) {
					this.#history.splice(
						this.#findLowestScoreIndex(entry.timestampTick),
						1,
					);
				}
			}
			for (const turn of preparedTurns) {
				this.#buffer.push(turn);
				while (this.#buffer.length > this.#bufferCapacity) {
					this.#buffer.shift();
				}
			}
			this.#version += 1;
			this.#activeReservation = undefined;
			return this.#version;
		});
	}

	/**
	 * Delegates a staged versioned operation to the transaction helper.
	 * @param transaction Operation that performs durable CAS and then calls commitBatch.
	 * @returns The committed version.
	 */
	commit(transaction: { commit(): Promise<number> }): Promise<number> {
		return transaction.commit();
	}

	/** Rejects direct mutation while another turn owns the optimistic reservation. */
	#assertNoReservation(): void {
		if (this.#activeReservation !== undefined) {
			throw new LedgerVersionConflictError();
		}
	}

	/** Reads and validates the injected current campaign tick. */
	#readCurrentTick(): number {
		const tick = this.#now();
		if (!Number.isSafeInteger(tick) || tick < 0) {
			throw new RangeError("now must return a non-negative safe-integer campaign tick");
		}
		return tick;
	}

	/** Finds the earliest entry among those tied for the lowest eviction score. */
	#findLowestScoreIndex(nowTick: number): number {
		const entityFrequencies = new Map<string, number>();
		for (const entry of this.#history) {
			for (const entity of new Set(entry.involvedEntities)) {
				entityFrequencies.set(entity, (entityFrequencies.get(entity) ?? 0) + 1);
			}
		}

		let lowestIndex = 0;
		let lowestScore = this.#scoreEntry(this.#history[0], nowTick, entityFrequencies);
		for (let index = 1; index < this.#history.length; index += 1) {
			const score = this.#scoreEntry(this.#history[index], nowTick, entityFrequencies);
			if (score < lowestScore) {
				lowestIndex = index;
				lowestScore = score;
			}
		}
		return lowestIndex;
	}

	/** Applies the configured recency and entity-overlap eviction score. */
	#scoreEntry(entry: LedgerEntry, nowTick: number, entityFrequencies: Map<string, number>): number {
		let entityOverlap = 0;
		for (const entity of new Set(entry.involvedEntities)) {
			if ((entityFrequencies.get(entity) ?? 0) > 1) {
				entityOverlap += 1;
			}
		}

		const recencyScore = entry.confidence *
			(1 / (RECENCY_DENOMINATOR_BASE_TICKS + (nowTick - entry.timestampTick)));
		const overlapScore = ENTITY_OVERLAP_SCORE_WEIGHT * entityOverlap;
		return recencyScore + overlapScore;
	}
}