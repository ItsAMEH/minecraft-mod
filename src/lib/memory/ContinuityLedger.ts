import "server-only";

/**
 * Continuity context assembly caveats:
 * 1. maxTokenEstimate is not a hard total cap: history, active turns, and permanent facts are appended unconditionally; only non-permanent facts respect the budget.
 * 2. Mandatory permanent facts can still be excluded by the positive-score filter or the 50-candidate limit before append.
 */

import { FactRepository } from "@/lib/memory/FactRepository";
import { LedgerEntry } from "@/lib/memory/LedgerEntry";

/** Maximum number of compressed history entries retained. */
const MAX_HISTORY_ENTRIES = 20;
/** Maximum number of raw turn payloads retained. */
const MAX_ACTIVE_TURNS = 3;
/** Approximate characters per token for bounded prompt construction. */
const CHARS_PER_TOKEN = 4;
/** Maximum relevant facts considered for prompt construction. */
const FACT_CANDIDATE_LIMIT = 50;

/** Combines recent events and relevant facts into bounded prompt context. */
export class ContinuityLedger {
	readonly #repository: FactRepository;
	#compressedHistory: LedgerEntry[] = [];
	#activeBuffer: string[] = [];

	/**
	 * Creates a ledger backed by a fact repository.
	 * @param repository Fact source used for retrieval.
	 * @remarks Retains the repository reference for synchronous retrieval.
	 */
	constructor(repository: FactRepository) {
		this.#repository = repository;
	}

	/**
	 * Adds a summarized event and evicts the oldest entries past the cap.
	 * @param entry Compressed event to retain.
	 * @returns Nothing.
	 * @remarks Mutates the bounded history buffer synchronously.
	 */
	addLedgerEntry(entry: LedgerEntry): void {
		this.#compressedHistory.push(entry);
		// Mutation completes synchronously in one isolate, so no lock is needed.
		while (this.#compressedHistory.length > MAX_HISTORY_ENTRIES) {
			this.#compressedHistory.shift();
		}
	}

	/**
	 * Adds a raw turn payload and evicts the oldest turns past the cap.
	 * @param rawTurn Serialized payload to retain.
	 * @returns Nothing.
	 * @remarks Mutates the bounded active-turn buffer synchronously.
	 */
	addTurnPayload(rawTurn: string): void {
		this.#activeBuffer.push(rawTurn);
		while (this.#activeBuffer.length > MAX_ACTIVE_TURNS) {
			this.#activeBuffer.shift();
		}
	}

	/**
	 * Estimates tokens using a fixed character ratio.
	 * @param text Text to estimate.
	 * @returns The floored token estimate.
	 */
	estimateTokens(text: string): number {
		return Math.floor(text.length / CHARS_PER_TOKEN);
	}

	/**
	 * Serializes recent context and appends facts under the non-permanent budget.
	 * @param currentTurnMarkers Markers describing the active turn.
	 * @param maxTokenEstimate Token budget for non-permanent facts.
	 * @returns Newline-separated prompt context.
	 */
	serializeToBoundedContext(
		currentTurnMarkers: ReadonlySet<string>,
		maxTokenEstimate: number,
	): string {
		const contextBuilder: string[] = [];
		let currentTokenCount = 0;

		for (const entry of this.#compressedHistory) {
			const line = entry.toSerializedContext();
			contextBuilder.push(line);
			currentTokenCount += this.estimateTokens(line);
		}

		for (const line of this.#activeBuffer) {
			contextBuilder.push(line);
			currentTokenCount += this.estimateTokens(line);
		}

		const candidates = this.#repository.retrieveRelevantFacts(
			currentTurnMarkers,
			FACT_CANDIDATE_LIMIT,
		);

		for (const fact of candidates) {
			if (!fact.isPermanent) {
				continue;
			}
			const line = fact.toSerializedContext();
			contextBuilder.push(line);
			currentTokenCount += this.estimateTokens(line);
		}

		for (const fact of candidates) {
			if (fact.isPermanent) {
				continue;
			}
			const line = fact.toSerializedContext();
			const factTokens = this.estimateTokens(line);
			if (currentTokenCount + factTokens <= maxTokenEstimate) {
				contextBuilder.push(line);
				currentTokenCount += factTokens;
			}
		}

		return contextBuilder.join("\n");
	}
}