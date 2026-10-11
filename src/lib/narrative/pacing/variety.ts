// src/lib/narrative/pacing/variety.ts
/** Stage 2 assumption: recent events are ordered oldest to newest and contain only committed deliveries. */

import type { DynamicEvent, EventCategory } from "@/lib/narrative/events/registry";

/** Number of recent deliveries used for category repetition penalties. */
export const RECENT_EVENT_WINDOW = 6;
/** Number of recent deliveries inspected by the hostile-event cap. */
export const HOSTILE_CAP_WINDOW = 4;
/** Maximum hostile deliveries allowed inside the hostile-event window. */
export const HOSTILE_CAP_COUNT = 2;

/** Recent delivered event summary consumed by variety scoring. */
export interface RecentEventSummary {
	id: string;
	category: EventCategory;
	intensity: number;
	storyTurn: number;
}

/** Variety configuration independent of the pacing state machine. */
export interface VarietyConfig {
	recentEventWindow: number;
	hostileCapWindow: number;
	hostileCapCount: number;
	hostileCategories: ReadonlySet<EventCategory>;
}

/** Default event variety and hostile-share limits. */
export const DEFAULT_VARIETY_CONFIG: Readonly<VarietyConfig> = Object.freeze({
	recentEventWindow: RECENT_EVENT_WINDOW,
	hostileCapWindow: HOSTILE_CAP_WINDOW,
	hostileCapCount: HOSTILE_CAP_COUNT,
	hostileCategories: new Set<EventCategory>(["combat"]),
});

/**
 * Returns a deterministic multiplier that suppresses repeated or overrepresented events.
 * @param event Candidate event.
 * @param recentEvents Committed event summaries, oldest first.
 * @param config Variety windows and hostile categories.
 * @param eligibleCandidates Candidates that passed all other delivery predicates and gates.
 * @returns A weight multiplier in [0, 1].
 */
export function varietyModifier(
	event: DynamicEvent,
	recentEvents: readonly RecentEventSummary[],
	config: VarietyConfig = DEFAULT_VARIETY_CONFIG,
	eligibleCandidates: readonly DynamicEvent[] = [],
): number {
	const recent = recentEvents.slice(-config.recentEventWindow);
	if (recent.some((recentEvent) => recentEvent.id === event.id)) {
		return 0;
	}
	const hostileRecent = recentEvents.slice(-config.hostileCapWindow);
	if (
		config.hostileCategories.has(event.category) &&
		hostileRecent.filter((recentEvent) => config.hostileCategories.has(recentEvent.category)).length >=
			config.hostileCapCount
	) {
		return 0;
	}
	const previousEvent = recentEvents.at(-1);
	if (
		previousEvent?.category === event.category &&
		eligibleCandidates.some((candidate) => candidate.category !== event.category)
	) {
		return 0;
	}
	const sameCategoryCount = recent.filter((recentEvent) => recentEvent.category === event.category).length;
	return 1 / ((1 + sameCategoryCount) ** 2);
}
