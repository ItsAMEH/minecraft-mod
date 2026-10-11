// src/lib/narrative/pacing/config.ts
/** Scene-tag mappings used by the current campaign context builder. */

import type { EventCategory } from "@/lib/narrative/events/registry";
import type { Beat } from "@/lib/narrative/pacing/beat";
import {
	DEFAULT_VARIETY_CONFIG,
	HOSTILE_CAP_COUNT,
	HOSTILE_CAP_WINDOW,
	RECENT_EVENT_WINDOW,
} from "@/lib/narrative/pacing/variety";

/** Role assigned to event categories by the pacing cycle. */
export type EventRole = "BUILD" | "RELEASE" | "ANY";

/** Scene tag emitted when a named NPC spoke after the latest player/system action. */
export const DIALOGUE_TAGS: ReadonlySet<string> = Object.freeze(new Set(["dialogue"]));
/** Combat tag emitted by the current campaign encounter-state adapter. */
export const COMBAT_TAGS: ReadonlySet<string> = Object.freeze(new Set(["combat"]));
/** Open-scene tags emitted by the repository; unmatched calm turns default to exploration. */
export const OPEN_TAGS: ReadonlySet<string> = Object.freeze(new Set<string>());
/** Open-tag beat mapping observed in the repository; currently none are needed. */
export const OPEN_TAG_BEATS: Readonly<Record<string, Beat>> = Object.freeze({});

/** Runtime pacing thresholds and scene-tag mappings. */
export interface PacingConfig {
	enabled: boolean;
	minTurnsBetweenEvents: number;
	rampTurns: number;
	minRelaxationTurns: number;
	releaseTurns: number;
	pendingEventTtlTurns: number;
	stallEventsInBuildUp: number;
	buildUpBaseIntensity: number;
	releaseMaxIntensity: number;
	peakReleaseDrop: number;
	recentEventWindow: number;
	hostileCapWindow: number;
	hostileCapCount: number;
	restrictedProbabilityScale: number;
	restrictedMaxIntensity: number;
	plotFactWeightMin: number;
	infoDumpFactCount: number;
	establishingTurns: number;
	entityMemoryTurns: number;
	protectionAfterglowTurns: number;
	realizeEventsWithModel: boolean;
	dialogueTags: ReadonlySet<string>;
	combatTags: ReadonlySet<string>;
	openTagBeats: Readonly<Record<string, Beat>>;
	hostileCategories: ReadonlySet<EventCategory>;
	categoryRoles: Readonly<Record<EventCategory, EventRole>>;
}

/** Default pacing behavior and event-category role mapping. */
export const DEFAULT_PACING_CONFIG: Readonly<PacingConfig> = createPacingConfig();

/**
 * Validates and freezes pacing options.
 * @param overrides Values replacing the pacing defaults.
 * @returns A complete immutable pacing configuration.
 * @throws RangeError when a threshold is invalid.
 */
export function createPacingConfig(overrides: Partial<PacingConfig> = {}): Readonly<PacingConfig> {
	const config: PacingConfig = {
		enabled: true,
		minTurnsBetweenEvents: 6,
		rampTurns: 6,
		minRelaxationTurns: 4,
		releaseTurns: 3,
		pendingEventTtlTurns: 4,
		stallEventsInBuildUp: 3,
		buildUpBaseIntensity: 2,
		releaseMaxIntensity: 2,
		peakReleaseDrop: 0.25,
		recentEventWindow: RECENT_EVENT_WINDOW,
		hostileCapWindow: HOSTILE_CAP_WINDOW,
		hostileCapCount: HOSTILE_CAP_COUNT,
		restrictedProbabilityScale: 0.5,
		restrictedMaxIntensity: 2,
		plotFactWeightMin: 70,
		infoDumpFactCount: 3,
		establishingTurns: 1,
		entityMemoryTurns: 5,
		protectionAfterglowTurns: 1,
		realizeEventsWithModel: false,
		dialogueTags: DIALOGUE_TAGS,
		combatTags: COMBAT_TAGS,
		openTagBeats: OPEN_TAG_BEATS,
		hostileCategories: DEFAULT_VARIETY_CONFIG.hostileCategories,
		categoryRoles: Object.freeze({
			combat: "BUILD",
			complication: "BUILD",
			environmental: "BUILD",
			omen: "BUILD",
			social: "ANY",
			discovery: "RELEASE",
			opportunity: "RELEASE",
		}),
		...overrides,
	};
	const nonNegativeIntegers: Array<[string, number]> = [
		["minTurnsBetweenEvents", config.minTurnsBetweenEvents],
		["minRelaxationTurns", config.minRelaxationTurns],
		["releaseTurns", config.releaseTurns],
		["pendingEventTtlTurns", config.pendingEventTtlTurns],
		["stallEventsInBuildUp", config.stallEventsInBuildUp],
		["establishingTurns", config.establishingTurns],
		["protectionAfterglowTurns", config.protectionAfterglowTurns],
	];
	for (const [name, value] of nonNegativeIntegers) {
		if (!Number.isSafeInteger(value) || value < 0) {
			throw new RangeError(`${name} must be a non-negative safe integer`);
		}
	}
	const positiveIntegers: Array<[string, number]> = [
		["rampTurns", config.rampTurns],
		["hostileCapWindow", config.hostileCapWindow],
		["hostileCapCount", config.hostileCapCount],
		["infoDumpFactCount", config.infoDumpFactCount],
		["entityMemoryTurns", config.entityMemoryTurns],
		["recentEventWindow", config.recentEventWindow],
	];
	for (const [name, value] of positiveIntegers) {
		if (!Number.isSafeInteger(value) || value < 1) {
			throw new RangeError(`${name} must be a positive safe integer`);
		}
	}
	for (const [name, value] of [
		["buildUpBaseIntensity", config.buildUpBaseIntensity],
		["releaseMaxIntensity", config.releaseMaxIntensity],
		["restrictedMaxIntensity", config.restrictedMaxIntensity],
	] as const) {
		if (!Number.isSafeInteger(value) || value < 1 || value > 5) {
			throw new RangeError(`${name} must be an integer from 1 through 5`);
		}
	}
	for (const [name, value] of [
		["peakReleaseDrop", config.peakReleaseDrop],
		["restrictedProbabilityScale", config.restrictedProbabilityScale],
	] as const) {
		if (!Number.isFinite(value) || value < 0 || value > 1) {
			throw new RangeError(`${name} must be in [0, 1]`);
		}
	}
	if (!Number.isFinite(config.plotFactWeightMin) || config.plotFactWeightMin < 0) {
		throw new RangeError("plotFactWeightMin must be finite and non-negative");
	}
	return Object.freeze({
		...config,
		dialogueTags: new Set(config.dialogueTags),
		combatTags: new Set(config.combatTags),
		openTagBeats: Object.freeze({ ...config.openTagBeats }),
		hostileCategories: new Set(config.hostileCategories),
		categoryRoles: Object.freeze({ ...config.categoryRoles }),
	});
}
