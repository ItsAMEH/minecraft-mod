// src/lib/narrative/events/catalog.ts
/** Baseline, tag-agnostic dynamic events so TensionTracker.maybeTrigger always has real candidates; campaigns may register more via EventRegistry. */

import type { DynamicEvent } from "@/lib/narrative/events/registry";

/** Default catalog of session-agnostic narrative beats registered for every director. */
export const DEFAULT_NARRATIVE_EVENTS: readonly DynamicEvent[] = Object.freeze([
	Object.freeze({
		id: "AMBIENT_OMEN",
		minLevel: 1,
		baseIntensity: 1,
		requiredTags: [],
		forbiddenFactIds: [],
		promptFragment: "A subtle omen stirs the air, hinting that unseen forces are watching.",
		weight: 3,
		cooldownSeconds: 300,
	}),
	Object.freeze({
		id: "WANDERING_STRANGER",
		minLevel: 1,
		baseIntensity: 2,
		requiredTags: [],
		forbiddenFactIds: [],
		promptFragment: "A wandering stranger crosses the party's path, offering rumor or warning.",
		weight: 2,
		cooldownSeconds: 450,
	}),
	Object.freeze({
		id: "RUMOR_OF_DANGER",
		minLevel: 1,
		baseIntensity: 2,
		requiredTags: [],
		forbiddenFactIds: [],
		promptFragment: "Word spreads of a growing danger nearby, raising the stakes of delay.",
		weight: 2,
		cooldownSeconds: 400,
	}),
	Object.freeze({
		id: "PATROL_ENCOUNTER",
		minLevel: 2,
		baseIntensity: 3,
		requiredTags: [],
		forbiddenFactIds: [],
		promptFragment: "An armed patrol takes notice of the party's presence and moves to intervene.",
		weight: 2,
		cooldownSeconds: 500,
	}),
	Object.freeze({
		id: "SUDDEN_AMBUSH",
		minLevel: 3,
		baseIntensity: 4,
		requiredTags: [],
		forbiddenFactIds: [],
		promptFragment: "Hostiles spring a sudden ambush, forcing the party into immediate danger.",
		weight: 1,
		cooldownSeconds: 600,
	}),
]);
