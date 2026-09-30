// src/lib/narrative/director/transaction.ts
/** Stage 5 assumption: durable compare-and-swap completes before the synchronous in-memory ledger batch is applied. */

import {
	LedgerVersionConflictError,
	type ContinuityLedger,
	type LedgerCommitBatch,
} from "@/lib/narrative/ledger/continuity-ledger";
import type { NarrativeRepository, NarrativeWriteTransaction } from "@/lib/narrative/persistence/repository";

/** Indicates a stale snapshot that must be rebuilt before retrying a turn. */
export class StaleStateError extends Error {
	/** Creates the optimistic-concurrency conflict error. */
	constructor(message = "Narrative state changed while this turn was being processed") {
		super(message);
		this.name = "StaleStateError";
	}
}

/** Versioned, staged turn transaction. Mutations are applied only by commit(). */
export class NarrativeTransaction {
	readonly beginVersion: number;
	readonly #sessionId: string;
	readonly #ledger: ContinuityLedger;
	readonly #repository: NarrativeRepository;
	readonly #batch: LedgerCommitBatch;
	readonly #persist: (transaction: NarrativeWriteTransaction) => Promise<void>;
	readonly #afterCommit: Array<() => void>;

	/**
	 * Captures the ledger version and prepares persistence/in-memory transaction effects.
	 * @param options Session, ledger, repository, staged writes, and synchronous post-commit effects.
	 */
	constructor(options: {
		sessionId: string;
		beginVersion: number;
		ledger: ContinuityLedger;
		repository: NarrativeRepository;
		batch: LedgerCommitBatch;
		persist: (transaction: NarrativeWriteTransaction) => Promise<void>;
		afterCommit?: Array<() => void>;
	}) {
		for (const turn of options.batch.turns) {
			if (!Number.isFinite(turn.tokenEstimate) || turn.tokenEstimate < 0) {
				throw new RangeError("staged turn tokenEstimate must be finite and non-negative");
			}
		}
		this.beginVersion = options.beginVersion;
		this.#sessionId = options.sessionId;
		this.#ledger = options.ledger;
		this.#repository = options.repository;
		this.#batch = options.batch;
		this.#persist = options.persist;
		this.#afterCommit = options.afterCommit ?? [];
	}

	/**
	 * Rechecks the version, persists writes atomically, then applies the in-memory batch.
	 * @returns The new ledger version.
	 * @throws StaleStateError when the observed version is no longer current.
	 */
	async commit(): Promise<number> {
		if (this.#ledger.version() !== this.beginVersion) {
			throw new StaleStateError();
		}
		let reservation;
		try {
			reservation = await this.#ledger.reserveVersion(this.beginVersion);
		} catch (error) {
			if (error instanceof LedgerVersionConflictError) {
				throw new StaleStateError();
			}
			throw error;
		}

		try {
			await this.#repository.withVersion(
				this.#sessionId,
				this.beginVersion,
				this.#persist,
			);
			const committedVersion = await this.#ledger.commitBatch(
				this.beginVersion,
				this.#batch,
				reservation,
			);
			for (const effect of this.#afterCommit) {
				effect();
			}
			return committedVersion;
		} catch (error) {
			await this.#ledger.cancelReservation(reservation);
			if (error instanceof StaleStateError) {
				throw error;
			}
			if (error instanceof LedgerVersionConflictError) {
				throw new StaleStateError();
			}
			throw error;
		}
	}
}