import "server-only";

/** Immutable, serializable facts used to ground campaign continuity. */

/** Initialization fields for a pinned campaign fact. */
export interface PinnedFactInit {
	id: string;
	what: string;
	who?: Iterable<string>;
	when: string;
	where: string;
	why: string;
	priorityWeight?: number;
	isPermanent?: boolean;
	entityMarkers?: Iterable<string>;
	zoneMarkers?: Iterable<string>;
	topicKeywords?: Iterable<string>;
}

/** Rejects nullish values at the runtime boundary despite the static string type. */
function requireNonNull(value: string | null | undefined, field: string): string {
	if (value === null || value === undefined) {
		throw new TypeError(`${field} must not be null`);
	}

	return value;
}

/** Copies an iterable into a fresh insertion-ordered set. */
function copyToSet(source?: Iterable<string> | null): ReadonlySet<string> {
	return new Set(source ?? []);
}

/** Stores one fact without exposing mutable internal marker collections. */
export class PinnedFact {
	#id: string;
	#what: string;
	#who: ReadonlySet<string>;
	#when: string;
	#where: string;
	#why: string;
	#priorityWeight: number;
	#isPermanent: boolean;
	#entityMarkers: ReadonlySet<string>;
	#zoneMarkers: ReadonlySet<string>;
	#topicKeywords: ReadonlySet<string>;

	/**
	 * Creates an immutable fact and defensively copies each marker collection.
	 * @param init Fact content and optional retrieval metadata.
	 * @remarks Copies all supplied marker iterables and freezes the instance.
	 * @throws TypeError when a required scalar is nullish.
	 */
	constructor(init: PinnedFactInit) {
		this.#id = requireNonNull(init.id, "id");
		this.#what = requireNonNull(init.what, "what");
		this.#who = copyToSet(init.who);
		this.#when = requireNonNull(init.when, "when");
		this.#where = requireNonNull(init.where, "where");
		this.#why = requireNonNull(init.why, "why");
		this.#priorityWeight = init.priorityWeight ?? 0;
		this.#isPermanent = init.isPermanent ?? false;
		this.#entityMarkers = copyToSet(init.entityMarkers);
		this.#zoneMarkers = copyToSet(init.zoneMarkers);
		this.#topicKeywords = copyToSet(init.topicKeywords);
		Object.freeze(this);
	}

	/** @returns The fact identifier. */
	get id(): string {
		return this.#id;
	}

	/** @returns The fact's core statement. */
	get what(): string {
		return this.#what;
	}

	/** @returns A fresh copy of the involved-people set. */
	get who(): ReadonlySet<string> {
		return new Set(this.#who);
	}

	/** @returns The fact's time description. */
	get when(): string {
		return this.#when;
	}

	/** @returns The fact's location description. */
	get where(): string {
		return this.#where;
	}

	/** @returns The fact's rationale. */
	get why(): string {
		return this.#why;
	}

	/** @returns The fact's retrieval priority. */
	get priorityWeight(): number {
		return this.#priorityWeight;
	}

	/** @returns Whether the fact is mandatory in bounded context selection. */
	get isPermanent(): boolean {
		return this.#isPermanent;
	}

	/** @returns A fresh copy of the entity markers. */
	get entityMarkers(): ReadonlySet<string> {
		return new Set(this.#entityMarkers);
	}

	/** @returns A fresh copy of the zone markers. */
	get zoneMarkers(): ReadonlySet<string> {
		return new Set(this.#zoneMarkers);
	}

	/** @returns A fresh copy of the topic keywords. */
	get topicKeywords(): ReadonlySet<string> {
		return new Set(this.#topicKeywords);
	}

	/** @returns A new set containing each category of retrieval marker. */
	markerUnion(): ReadonlySet<string> {
		return new Set([
			...this.#entityMarkers,
			...this.#zoneMarkers,
			...this.#topicKeywords,
		]);
	}

	/**
	 * Serializes the fact for a model prompt.
	 * Object.freeze does NOT stop Set.add(); immutability depends on getters returning copies.
	 * @returns The stable prompt representation of this fact.
	 */
	toSerializedContext(): string {
		const whoAsCommaSeparated = [...this.#who].join(", ");
		return `[FACT: ${this.#id}] WHAT: ${this.#what} | WHO: ${whoAsCommaSeparated} | WHEN: ${this.#when} | WHERE: ${this.#where} | WHY: ${this.#why}`;
	}

	/**
	 * Compares facts by their stable identifier.
	 * @param other Fact to compare.
	 * @returns Whether both facts have the same identifier.
	 */
	equals(other: PinnedFact): boolean {
		return this.#id === other.#id;
	}

	/** @returns The serialized prompt representation. */
	toString(): string {
		return this.toSerializedContext();
	}
}