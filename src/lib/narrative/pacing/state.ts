// src/lib/narrative/pacing/state.ts
/** Stage 3 assumption: pacing state contains JSON-safe event definitions only and is never stored in worldState. */

import { z } from "zod";
import type { DynamicEvent, EventCategory } from "@/lib/narrative/events/registry";
import { type Beat, type BeatInference } from "@/lib/narrative/pacing/beat";
import type { PacingConfig } from "@/lib/narrative/pacing/config";

/** Current narrative pacing phase. */
export type PacingPhase = "BUILD_UP" | "PEAK" | "RELEASE" | "RELAXATION";

/** JSON-serializable state for one narrative session. */
export interface PacingState {
	version: 1;
	phase: PacingPhase;
	phaseSinceStoryTurn: number;
	storyTurn: number;
	lastEventStoryTurn: number | null;
	eventsThisPhase: number;
	peakTension: number;
	lastLocation: string | null;
	lastEstablishingStoryTurn: number | null;
	lastEstablishingBeat: Beat | null;
	recentBeats: Beat[];
	recentEntitySets: string[][];
	lastPlotProtectedStoryTurn: number | null;
	recentEvents: Array<{
		id: string;
		category: EventCategory;
		intensity: number;
		storyTurn: number;
	}>;
	pending: {
		event: DynamicEvent;
		armedAtStoryTurn: number;
		expiresAtStoryTurn: number;
	} | null;
}

/** Observation committed to advance pacing by one story turn. */
export interface PacingObservation {
	beat: BeatInference;
	tension: number;
	lowTension: boolean;
	deliveredEvent: { id: string; category: EventCategory; intensity: number } | null;
	resolvedPlotThisTurn: boolean;
	location?: string;
	entities?: string[];
}

const eventCategorySchema = z.enum([
	"combat",
	"complication",
	"environmental",
	"omen",
	"social",
	"discovery",
	"opportunity",
]);
const beatSchema = z.enum([
	"PLOT_POINT",
	"EXPOSITION",
	"WORLDBUILDING",
	"DIALOGUE",
	"ACTION",
	"TRAVEL",
	"EXPLORATION",
	"DOWNTIME",
	"UNKNOWN",
]);
const eventSchema = z.object({
	id: z.string().min(1),
	category: eventCategorySchema,
	minLevel: z.number().int().nonnegative(),
	baseIntensity: z.union([
		z.literal(1),
		z.literal(2),
		z.literal(3),
		z.literal(4),
		z.literal(5),
	]),
	requiredTags: z.array(z.string()),
	forbiddenFactIds: z.array(z.string()),
	promptFragment: z.string(),
	weight: z.number().positive(),
	cooldownSeconds: z.number().nonnegative(),
}).strict();

/** Runtime validator for persisted pacing state. */
export const pacingStateSchema = z.object({
	version: z.literal(1),
	phase: z.enum(["BUILD_UP", "PEAK", "RELEASE", "RELAXATION"]),
	phaseSinceStoryTurn: z.number().int().nonnegative(),
	storyTurn: z.number().int().nonnegative(),
	lastEventStoryTurn: z.number().int().nonnegative().nullable(),
	eventsThisPhase: z.number().int().nonnegative(),
	peakTension: z.number().min(0).max(1),
	lastLocation: z.string().nullable(),
	lastEstablishingStoryTurn: z.number().int().nonnegative().nullable(),
	lastEstablishingBeat: beatSchema.nullable(),
	recentBeats: z.array(beatSchema),
	recentEntitySets: z.array(z.array(z.string())),
	lastPlotProtectedStoryTurn: z.number().int().nonnegative().nullable(),
	recentEvents: z.array(z.object({
		id: z.string().min(1),
		category: eventCategorySchema,
		intensity: z.number().int().min(1).max(5),
		storyTurn: z.number().int().nonnegative(),
	}).strict()),
	pending: z.object({
		event: eventSchema,
		armedAtStoryTurn: z.number().int().nonnegative(),
		expiresAtStoryTurn: z.number().int().nonnegative(),
	}).strict().nullable(),
}).strict();

/**
 * Creates an initial calm pacing state.
 * @returns A fresh state with empty history and counters.
 */
export function createInitialPacingState(): PacingState {
	return {
		version: 1,
		phase: "RELAXATION",
		phaseSinceStoryTurn: 0,
		storyTurn: 0,
		lastEventStoryTurn: null,
		eventsThisPhase: 0,
		peakTension: 0,
		lastLocation: null,
		lastEstablishingStoryTurn: null,
		lastEstablishingBeat: null,
		recentBeats: [],
		recentEntitySets: [],
		lastPlotProtectedStoryTurn: null,
		recentEvents: [],
		pending: null,
	};
}

/**
 * Validates persisted pacing data without allowing corrupt state to break a turn.
 * @param value Untrusted JSON from persistence.
 * @returns A parsed state or a fresh initial state when validation fails.
 */
export function parsePacingState(value: unknown): PacingState {
	const parsed = pacingStateSchema.safeParse(value);
	return parsed.success ? parsed.data : createInitialPacingState();
}

/**
 * Advances the pacing phase and history by one committed story turn.
 * @param state Prior pacing state.
 * @param observation Committed beat, tension, and event outcome.
 * @param config Pacing thresholds and category role mapping.
 * @returns A new pacing state; the input is not mutated.
 */
export function advancePacing(
	state: PacingState,
	observation: PacingObservation,
	config: PacingConfig,
): PacingState {
	const storyTurn = state.storyTurn + 1;
	const recentBeats = [...state.recentBeats, observation.beat.beat].slice(-5);
	const recentEntitySets = observation.entities === undefined
		? [...state.recentEntitySets]
		: [...state.recentEntitySets, [...new Set(observation.entities.map((entity) => entity.trim()))]]
			.slice(-config.entityMemoryTurns);
	const recentEvents = observation.deliveredEvent === null
		? [...state.recentEvents]
		: [...state.recentEvents, {
			...observation.deliveredEvent,
			storyTurn,
		}].slice(-config.recentEventWindow);
	const stateAfterObservation: PacingState = {
		...state,
		storyTurn,
		recentBeats,
		recentEntitySets,
		recentEvents,
		lastLocation: observation.location ?? state.lastLocation,
		lastEstablishingStoryTurn: observation.beat.establishingScene
			? storyTurn
			: state.lastEstablishingStoryTurn,
		lastEstablishingBeat: observation.beat.establishingScene
			? observation.beat.establishingBeat ?? observation.beat.beat
			: state.lastEstablishingBeat,
		lastPlotProtectedStoryTurn:
			observation.resolvedPlotThisTurn || observation.beat.beat === "PLOT_POINT"
				? storyTurn
				: state.lastPlotProtectedStoryTurn,
		lastEventStoryTurn: observation.deliveredEvent === null
			? state.lastEventStoryTurn
			: storyTurn,
		eventsThisPhase: observation.deliveredEvent === null
			? state.eventsThisPhase
			: state.eventsThisPhase + 1,
		peakTension: state.phase === "BUILD_UP" || state.phase === "PEAK"
			? Math.max(state.peakTension, observation.tension)
			: state.peakTension,
	};

	let nextPhase: PacingPhase | null = null;
	const turnsInPhase = storyTurn - state.phaseSinceStoryTurn;
	if (
		state.phase === "RELAXATION" &&
		turnsInPhase >= config.minRelaxationTurns &&
		observation.beat.permission === "OPEN"
	) {
		nextPhase = "BUILD_UP";
	} else if (state.phase === "BUILD_UP") {
		if (
			!observation.lowTension ||
			(observation.deliveredEvent !== null && observation.deliveredEvent.intensity >= 4)
		) {
			nextPhase = "PEAK";
		} else if (stateAfterObservation.eventsThisPhase >= config.stallEventsInBuildUp) {
			nextPhase = "RELAXATION";
		}
	} else if (
		state.phase === "PEAK" &&
		(
			observation.lowTension ||
			observation.resolvedPlotThisTurn ||
			stateAfterObservation.peakTension - observation.tension >= config.peakReleaseDrop
		)
	) {
		nextPhase = "RELEASE";
	} else if (state.phase === "RELEASE") {
		const released = observation.deliveredEvent !== null &&
			config.categoryRoles[observation.deliveredEvent.category] === "RELEASE";
		if (turnsInPhase >= config.releaseTurns || released) {
			nextPhase = "RELAXATION";
		}
	}
	if (nextPhase === null) {
		return stateAfterObservation;
	}
	return {
		...stateAfterObservation,
		phase: nextPhase,
		phaseSinceStoryTurn: storyTurn,
		eventsThisPhase: 0,
		peakTension: nextPhase === "BUILD_UP" ? observation.tension : stateAfterObservation.peakTension,
	};
}
