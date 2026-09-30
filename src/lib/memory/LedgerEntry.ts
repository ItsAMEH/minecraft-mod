import "server-only";

/** Immutable compressed event in a campaign's recent history. */

/** Initialization fields for a compressed ledger entry. */
export interface LedgerEntryInit {
	timestamp: number;
	summary: string;
	involvedEntities?: Iterable<string>;
}

/** Represents one summarized campaign event. */
export class LedgerEntry {
	#timestamp: number;
	#summary: string;
	#involvedEntities: ReadonlySet<string>;

	/**
	 * Creates an entry and copies its involved-entity collection.
	 * @param init Event timestamp, summary, and optional entity markers.
	 * @remarks Copies the supplied entity iterable and freezes the instance.
	 */
	constructor(init: LedgerEntryInit) {
		this.#timestamp = init.timestamp;
		this.#summary = init.summary;
		this.#involvedEntities = new Set(init.involvedEntities ?? []);
		Object.freeze(this);
	}

	/** @returns The event timestamp. */
	get timestamp(): number {
		return this.#timestamp;
	}

	/** @returns The event summary. */
	get summary(): string {
		return this.#summary;
	}

	/** @returns A fresh copy of involved entity markers. */
	get involvedEntities(): ReadonlySet<string> {
		return new Set(this.#involvedEntities);
	}

	/** @returns The stable prompt representation of this ledger entry. */
	toSerializedContext(): string {
		return `[LEDGER @${this.#timestamp}] ${this.#summary}`;
	}
}