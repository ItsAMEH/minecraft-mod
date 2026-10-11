// src/lib/narrative/pacing/beat.ts
/** Scene tags are normalized labels; story signals are supplied by the director. */

import type { InputType } from "@/lib/narrative/domain/types";
import type { PacingConfig } from "@/lib/narrative/pacing/config";

/** Classified type of the current story moment. */
export type Beat =
	| "PLOT_POINT"
	| "EXPOSITION"
	| "WORLDBUILDING"
	| "DIALOGUE"
	| "ACTION"
	| "TRAVEL"
	| "EXPLORATION"
	| "DOWNTIME"
	| "UNKNOWN";

/** Whether random events may interrupt the current moment. */
export type BeatPermission = "PROTECTED" | "ACTIVE" | "OPEN" | "RESTRICTED";

/** Inferred story beat and the rules that produced it. */
export interface BeatInference {
	beat: Beat;
	permission: BeatPermission;
	reasons: string[];
	establishingScene?: boolean;
	establishingBeat?: Beat;
	protectedUntilTick?: number;
}

/** Fact evidence used for beat inference. */
export interface BeatFactSignal {
	id: string;
	priorityWeight: number;
	isPermanent?: boolean;
}

/** Previous-turn evidence retained in the pacing state. */
export interface PreviousBeatSignals {
	location: string | null;
	recentBeats: Beat[];
	recentEntitySets: string[][];
	lastProtectedTick: number | null;
	storyTurn: number;
	lastEstablishingStoryTurn?: number | null;
	lastEstablishingBeat?: Beat | null;
}

/** All non-LLM signals used to classify one narrative turn. */
export interface BeatSignals {
	tags: string[];
	location: string;
	entities: string[];
	timePhase: string;
	inputType: InputType;
	newFacts: BeatFactSignal[];
	resolvedFacts: BeatFactSignal[];
	unknownResolvedFactIds?: string[];
	previous: PreviousBeatSignals;
	tracker: { tension: number; lowTension: boolean };
	signalsAvailable: boolean;
}

/**
 * Infers a story beat using explicit metadata and fail-safe precedence.
 * @param signals Turn facts, context metadata, recent history, and tracker state.
 * @param config Validated pacing thresholds and mapped tag vocabulary.
 * @returns The strictest applicable beat permission with explanatory reasons.
 */
export function inferBeat(signals: BeatSignals, config: PacingConfig): BeatInference {
	const tags = new Set(
		signals.tags.map((tag) => tag.trim().toLowerCase()).filter((tag) => tag.length > 0),
	);
	const protectedRules: Array<{ beat: Beat; reason: string; establishing?: boolean }> = [];
	const activeReasons: string[] = [];
	const openBeats: Beat[] = [];
	const currentStoryTurn = signals.previous.storyTurn;
	const ignoredEvidenceReasons = (signals.unknownResolvedFactIds ?? []).length > 0
		? ["Unknown resolved fact IDs were ignored because their importance could not be verified."]
		: [];

	if (signals.newFacts.some((fact) =>
		fact.priorityWeight >= config.plotFactWeightMin || fact.isPermanent === true
	)) {
		protectedRules.push({ beat: "PLOT_POINT", reason: "A high-priority or permanent fact was established." });
	}
	if (signals.resolvedFacts.some((fact) => fact.priorityWeight >= config.plotFactWeightMin)) {
		protectedRules.push({ beat: "PLOT_POINT", reason: "A high-priority fact was resolved." });
	}
	if (signals.newFacts.length >= config.infoDumpFactCount) {
		protectedRules.push({
			beat: "EXPOSITION",
			reason: "Several new facts were established in one turn.",
		});
	}
	if (
		signals.previous.location !== null &&
		normalize(signals.location) !== normalize(signals.previous.location)
	) {
		protectedRules.push({
			beat: "WORLDBUILDING",
			reason: "The party entered a new location.",
			establishing: true,
		});
	}
	const knownEntities = new Set(
		signals.previous.recentEntitySets
			.slice(-config.entityMemoryTurns)
			.flat()
			.map(normalize),
	);
	if (signals.entities.some((entity) => !knownEntities.has(normalize(entity)))) {
		protectedRules.push({
			beat: "EXPOSITION",
			reason: "A previously unseen entity entered the scene.",
			establishing: true,
		});
	}
	if (
		signals.previous.lastEstablishingStoryTurn !== undefined &&
		signals.previous.lastEstablishingStoryTurn !== null &&
		signals.previous.lastEstablishingBeat !== undefined &&
		signals.previous.lastEstablishingBeat !== null &&
		currentStoryTurn > signals.previous.lastEstablishingStoryTurn &&
		currentStoryTurn - signals.previous.lastEstablishingStoryTurn < config.establishingTurns
	) {
		protectedRules.push({
			beat: signals.previous.lastEstablishingBeat,
			reason: "The scene is still in its establishing period.",
		});
	}
	if (intersects(tags, config.dialogueTags)) {
		protectedRules.push({ beat: "DIALOGUE", reason: "The scene is tagged as a conversation." });
	}
	const lastProtectedTick = signals.previous.lastProtectedTick;
	if (
		lastProtectedTick !== null &&
		currentStoryTurn >= lastProtectedTick &&
		currentStoryTurn - lastProtectedTick <= config.protectionAfterglowTurns
	) {
		protectedRules.push({ beat: "PLOT_POINT", reason: "The party is still in the reaction window after a plot beat." });
	}

	if (intersects(tags, config.combatTags) || !signals.tracker.lowTension) {
		activeReasons.push(
			intersects(tags, config.combatTags)
				? "The scene is tagged as combat."
				: "Tracker tension is not low.",
		);
	}

	for (const [tag, beat] of Object.entries(config.openTagBeats)) {
		if (tags.has(normalize(tag))) {
			openBeats.push(beat);
		}
	}
	if (protectedRules.length > 0) {
		const beats = protectedRules.map((rule) => rule.beat);
		const beat = beats.includes("PLOT_POINT")
			? "PLOT_POINT"
			: beats.includes("EXPOSITION")
				? "EXPOSITION"
				: beats.includes("WORLDBUILDING")
					? "WORLDBUILDING"
					: "DIALOGUE";
		return {
			beat,
			permission: "PROTECTED",
			...(protectedRules.some((rule) => rule.establishing)
				? {
					establishingScene: true,
					establishingBeat: protectedRules.find((rule) => rule.establishing)?.beat,
				}
				: {}),
			reasons: [
				...ignoredEvidenceReasons,
				...protectedRules.map((rule) => rule.reason),
				...openBeats.map(() => "An open-scene tag also matched, but protected evidence takes precedence."),
				...activeReasons.map(() => "Active-scene evidence also matched, but protected evidence takes precedence."),
			],
		};
	}
	if (activeReasons.length > 0) {
		return {
			beat: "ACTION",
			permission: "ACTIVE",
			reasons: [...ignoredEvidenceReasons, ...activeReasons],
		};
	}
	if (openBeats.length > 0) {
		return {
			beat: openBeats[0],
			permission: "OPEN",
			reasons: [...ignoredEvidenceReasons, "An explicitly mapped open-scene tag matched."],
		};
	}
	const unavailable = !signals.signalsAvailable && tags.size === 0;
	if (unavailable) {
		return {
			beat: "UNKNOWN",
			permission: "RESTRICTED",
			reasons: [
				...ignoredEvidenceReasons,
				"Turn signals are unavailable and no recognized scene tags were supplied.",
			],
		};
	}
	return {
		beat: "EXPLORATION",
		permission: "OPEN",
		reasons: [
			...ignoredEvidenceReasons,
			"No protected or active rule matched; the moment is open for exploration.",
		],
	};
}

/** Normalizes context labels for deterministic matching. */
function normalize(value: string): string {
	return value.trim().toLowerCase();
}

/** Tests case-normalized intersection between two tag collections. */
function intersects(tags: ReadonlySet<string>, expected: ReadonlySet<string>): boolean {
	for (const tag of expected) {
		if (tags.has(normalize(tag))) {
			return true;
		}
	}
	return false;
}
