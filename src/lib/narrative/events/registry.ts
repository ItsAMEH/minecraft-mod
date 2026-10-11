// src/lib/narrative/events/registry.ts
/** Stage 4 assumption: tags and fact IDs use exact, case-sensitive identity matching. */

/** Narrative role used to pace an event category. */
export type EventCategory =
	| "combat"
	| "complication"
	| "environmental"
	| "omen"
	| "social"
	| "discovery"
	| "opportunity";

/** One weighted, predicate-gated dynamic world event. */
export interface DynamicEvent {
	id: string;
	category: EventCategory;
	minLevel: number;
	baseIntensity: 1 | 2 | 3 | 4 | 5;
	requiredTags: string[];
	forbiddenFactIds: string[];
	promptFragment: string;
	weight: number;
	/** Per-event cooldown duration, in seconds (s). */
	cooldownSeconds: number;
}

/** Copies a dynamic event and its mutable predicate arrays. */
function copyEvent(event: DynamicEvent): DynamicEvent {
	return {
		...event,
		requiredTags: [...event.requiredTags],
		forbiddenFactIds: [...event.forbiddenFactIds],
	};
}

/** Compares event identifiers by code unit. */
function compareIds(a: string, b: string): number {
	if (a < b) {
		return -1;
	}
	if (a > b) {
		return 1;
	}
	return 0;
}

/** Thread-safe in-memory registry of dynamic events. */
export class EventRegistry {
	readonly #events = new Map<string, DynamicEvent>();
	#tail: Promise<void> = Promise.resolve();

	/**
	 * Registers or replaces an event by identifier.
	 * @param event Event definition and eligibility predicates.
	 * @returns A promise fulfilled after the registry mutation.
	 * @throws RangeError when event bounds or weight are invalid.
	 */
	register(event: DynamicEvent): Promise<void> {
		this.#validateEvent(event);
		const eventCopy = copyEvent(event);
		return this.#runExclusive(() => {
			this.#events.set(eventCopy.id, eventCopy);
		});
	}

	/**
	 * Unregisters one event.
	 * @param id Event identifier.
	 * @returns A promise resolving to whether an event was removed.
	 */
	unregister(id: string): Promise<boolean> {
		return this.#runExclusive(() => this.#events.delete(id));
	}

	/**
	 * Returns events satisfying level, tag, and active-fact predicates.
	 * @param level Current character or campaign level.
	 * @param tags Tags available in the current scene.
	 * @param activeFactIds Fact IDs currently active in the campaign.
	 * @returns Defensive event copies sorted by ID.
	 * @throws RangeError when level is not finite and non-negative.
	 */
	eligible(level: number, tags: string[], activeFactIds: string[]): Promise<DynamicEvent[]> {
		if (!Number.isFinite(level) || level < 0) {
			throw new RangeError("level must be finite and non-negative");
		}
		const activeTags = new Set(tags);
		const activeFacts = new Set(activeFactIds);
		return this.#runExclusive(() => {
			const events = [...this.#events.values()]
				.filter((event) => {
					if (event.minLevel > level) {
						return false;
					}
					if (!event.requiredTags.every((tag) => activeTags.has(tag))) {
						return false;
					}
					return !event.forbiddenFactIds.some((factId) => activeFacts.has(factId));
				})
				.sort((a, b) => compareIds(a.id, b.id));
			return events.map(copyEvent);
		});
	}

	/** Validates event fields before taking the registry lock. */
	#validateEvent(event: DynamicEvent): void {
		const validIntensity = [1, 2, 3, 4, 5].includes(event.baseIntensity);
		if (event.id.length === 0 || !validIntensity) {
			throw new RangeError("event requires an ID and intensity from 1 through 5");
		}
		if (![
			"combat",
			"complication",
			"environmental",
			"omen",
			"social",
			"discovery",
			"opportunity",
		].includes(event.category)) {
			throw new RangeError("event category is invalid");
		}
		if (!Number.isSafeInteger(event.minLevel) || event.minLevel < 0) {
			throw new RangeError("minLevel must be a non-negative integer");
		}
		if (!Number.isFinite(event.weight) || event.weight <= 0) {
			throw new RangeError("weight must be finite and positive");
		}
		if (!Number.isFinite(event.cooldownSeconds) || event.cooldownSeconds < 0) {
			throw new RangeError("cooldownSeconds must be finite and non-negative");
		}
	}

	/** Queues a synchronous registry operation in invocation order. */
	#runExclusive<Result>(operation: () => Result): Promise<Result> {
		const result = this.#tail.then(operation);
		this.#tail = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}
}