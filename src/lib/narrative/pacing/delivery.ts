// src/lib/narrative/pacing/delivery.ts
/** Stage 4 assumption: the caller passes a tracker clone because maybeTrigger consumes cooldown state. */

import type { DynamicEvent } from "@/lib/narrative/events/registry";
import type { EventPredicateContext, TensionTracker } from "@/lib/narrative/tension/tracker";
import type { BeatInference } from "@/lib/narrative/pacing/beat";
import type { EventRole, PacingConfig } from "@/lib/narrative/pacing/config";
import type { PacingState } from "@/lib/narrative/pacing/state";
import { varietyModifier } from "@/lib/narrative/pacing/variety";

/** Pure gate result for one prospective story turn. */
export interface EventGate {
	minGapSatisfied: boolean;
	phaseAllowsEvents: boolean;
	allowedRoles: ReadonlySet<EventRole>;
	maxIntensity: number;
	probabilityScale: number;
}

/** Event selection, deferral, or suppression decision. */
export interface EventDeliveryDecision {
	action: "DELIVER" | "DEFER" | "NONE";
	event: DynamicEvent | null;
	nextPending: PacingState["pending"];
}

/**
 * Computes pacing gates without consuming random values or mutating state.
 * @param state Persisted pacing state before the current turn.
 * @param beat Inferred permissions for the current turn.
 * @param tracker Tracker eligibility signals.
 * @param config Validated pacing thresholds.
 * @returns Story-turn gap, phase, role, intensity, and probability gates.
 */
export function eventGate(
	state: PacingState,
	beat: BeatInference,
	tracker: Pick<TensionTracker, "lowTension">,
	config: PacingConfig,
): EventGate {
	const currentStoryTurn = state.storyTurn + 1;
	const gap = state.lastEventStoryTurn === null
		? config.minTurnsBetweenEvents
		: currentStoryTurn - state.lastEventStoryTurn;
	const minGapSatisfied = gap >= config.minTurnsBetweenEvents;
	const phaseAllowsEvents = state.phase === "BUILD_UP" || state.phase === "RELEASE";
	const allowedRoles: ReadonlySet<EventRole> = state.phase === "BUILD_UP"
		? new Set(["BUILD", "ANY"])
		: state.phase === "RELEASE"
			? new Set(["RELEASE", "ANY"])
			: new Set();
	let maxIntensity = state.phase === "BUILD_UP"
		? Math.min(5, config.buildUpBaseIntensity + state.eventsThisPhase)
		: state.phase === "RELEASE"
			? config.releaseMaxIntensity
			: 0;
	let probabilityScale = minGapSatisfied
		? Math.min(1, 0.25 + 0.75 * (gap - config.minTurnsBetweenEvents) / config.rampTurns)
		: 0;
	if (beat.permission === "RESTRICTED") {
		maxIntensity = Math.min(maxIntensity, config.restrictedMaxIntensity);
		probabilityScale *= config.restrictedProbabilityScale;
	}
	if (!tracker.lowTension) {
		probabilityScale = 0;
	}
	return {
		minGapSatisfied,
		phaseAllowsEvents,
		allowedRoles,
		maxIntensity,
		probabilityScale,
	};
}

/** Inputs needed to decide whether a due event is delivered or deferred. */
export interface DecideEventDeliveryInput {
	state: PacingState;
	beat: BeatInference;
	tracker: TensionTracker;
	eligibleEvents: DynamicEvent[];
	nowTick: number;
	notoriety: number;
	level: number;
	predicateContext: EventPredicateContext;
	rng: () => number;
	actionRejected?: boolean;
}

/**
 * Applies the pacing and beat gates to an already updated tracker clone.
 * @param input Tracker, event candidates, current context, and decision inputs.
 * @param config Validated pacing thresholds.
 * @returns One delivery action and the pending slot for the next state.
 */
export function decideEventDelivery(
	input: DecideEventDeliveryInput,
	config: PacingConfig,
): EventDeliveryDecision {
	if (input.actionRejected) {
		return { action: "NONE", event: null, nextPending: input.state.pending };
	}
	const currentStoryTurn = input.state.storyTurn + 1;
	let pending = input.state.pending;
	if (pending !== null && currentStoryTurn >= pending.expiresAtStoryTurn) {
		pending = null;
	}
	const gate = eventGate(input.state, input.beat, input.tracker, config);
	const allowedPermission = input.beat.permission === "OPEN" ||
		(input.beat.permission === "RESTRICTED" &&
			pending !== null &&
			pending.event.baseIntensity <= gate.maxIntensity);

	if (pending !== null) {
		const eventRole = config.categoryRoles[pending.event.category];
		const isStillEligible = input.tracker.isEventDeliverable(
			pending.event,
			input.nowTick,
			input.level,
			input.predicateContext,
		);
		if (!isStillEligible) {
			pending = null;
		} else if (
			allowedPermission &&
			gate.phaseAllowsEvents &&
			gate.minGapSatisfied &&
			gate.allowedRoles.has(eventRole) &&
			pending.event.baseIntensity <= gate.maxIntensity
		) {
			return { action: "DELIVER", event: pending.event, nextPending: null };
		} else {
			return { action: "NONE", event: null, nextPending: pending };
		}
	}

	if (!gate.minGapSatisfied || !gate.phaseAllowsEvents || gate.probabilityScale <= 0) {
		return { action: "NONE", event: null, nextPending: pending };
	}
	if (input.beat.permission === "ACTIVE") {
		return { action: "NONE", event: null, nextPending: pending };
	}
	const varietyConfig = {
		recentEventWindow: config.recentEventWindow,
		hostileCapWindow: config.hostileCapWindow,
		hostileCapCount: config.hostileCapCount,
		hostileCategories: config.hostileCategories,
	};
	const gateCandidates = input.eligibleEvents.filter((event) => {
		const eventRole = config.categoryRoles[event.category];
		return (
			gate.allowedRoles.has(eventRole) &&
			event.baseIntensity <= gate.maxIntensity &&
			input.tracker.isEventDeliverable(event, input.nowTick, input.level, input.predicateContext)
		);
	});
	const candidateEvents = gateCandidates.filter((event) =>
		varietyModifier(event, input.state.recentEvents, varietyConfig, gateCandidates) > 0
	);
	if (candidateEvents.length === 0) {
		return { action: "NONE", event: null, nextPending: pending };
	}
	const selected = input.tracker.maybeTrigger(
		input.nowTick,
		input.notoriety,
		input.level,
		candidateEvents,
		input.rng,
		{
			...input.predicateContext,
			probabilityScale: gate.probabilityScale,
			weightModifier: (event) => varietyModifier(
				event,
				input.state.recentEvents,
				varietyConfig,
				gateCandidates,
			),
		},
	);
	if (selected === null) {
		return { action: "NONE", event: null, nextPending: pending };
	}
	if (input.beat.permission === "PROTECTED") {
		return {
			action: "DEFER",
			event: null,
			nextPending: {
				event: selected,
				armedAtStoryTurn: currentStoryTurn,
				expiresAtStoryTurn: currentStoryTurn + config.pendingEventTtlTurns,
			},
		};
	}
	return { action: "DELIVER", event: selected, nextPending: null };
}
