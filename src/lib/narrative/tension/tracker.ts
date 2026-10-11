// src/lib/narrative/tension/tracker.ts
/**
 * Stage 4 assumptions: nowTick is an elapsed tick count and tickSeconds converts ticks to seconds (s); the injected time origin is zero.
 * tMinSeconds is hazard-free; only idle time beyond it is integrated, avoiding default-parameter saturation that would erase notoriety/level effects.
 */

import type { DynamicEvent } from "@/lib/narrative/events/registry";
import { DEFAULT_TENSION_CONFIG, type TensionConfig } from "@/lib/narrative/tension/config";

/** Notoriety and level normalization scale. */
const PERCENT_SCALE = 100;
/** Divisor used by the quadratic integrated-hazard term. */
const QUADRATIC_HAZARD_DIVISOR = 2;
/** Lower probability and hazard bound. */
const NON_NEGATIVE_MINIMUM = 0;
/** Upper probability bound. */
const PROBABILITY_MAXIMUM = 1;
/** Initial seconds represented by one tick until an update supplies tickSeconds. */
const DEFAULT_TICK_SECONDS = 1;

/** Optional predicate inputs needed to filter event tags and active facts. */
export interface EventPredicateContext {
	tags?: string[];
	activeFactIds?: string[];
	/** Multiplies each candidate's weight; zero excludes it. Defaults to 1. */
	weightModifier?: (event: DynamicEvent) => number;
	/** Multiplies trigger probability, clamped to [0, 1]. Defaults to 1. */
	probabilityScale?: number;
}

/**
 * Tracks smoothed tension and schedules dynamic events using a bounded Poisson hazard.
 * All time is supplied as tick counts plus an explicit seconds-per-tick value; no global clock or randomness is used.
 */
export class TensionTracker {
	readonly #config: TensionConfig;
	readonly #eventReadyAtSeconds = new Map<string, number>();
	#tension = 0;
	#lowTension = true;
	#lowTensionSinceTick = 0;
	#stateSinceTick = 0;
	#lastEventTick = 0;
	#nextEligibleAtSeconds = 0;
	#tickSeconds = DEFAULT_TICK_SECONDS;

	/**
	 * Creates a tracker with validated tension and hazard configuration.
	 * @param config Complete tension configuration.
	 * @throws RangeError when configuration values or thresholds are invalid.
	 */
	constructor(config: TensionConfig = DEFAULT_TENSION_CONFIG) {
		this.#validateConfig(config);
		this.#config = Object.freeze({ ...config });
	}

	/** Creates an independent tracker snapshot for event previews that must not consume cooldowns. */
	clone(): TensionTracker {
		const copy = new TensionTracker(this.#config);
		for (const [eventId, readyAtSeconds] of this.#eventReadyAtSeconds) {
			copy.#eventReadyAtSeconds.set(eventId, readyAtSeconds);
		}
		copy.#tension = this.#tension;
		copy.#lowTension = this.#lowTension;
		copy.#lowTensionSinceTick = this.#lowTensionSinceTick;
		copy.#stateSinceTick = this.#stateSinceTick;
		copy.#lastEventTick = this.#lastEventTick;
		copy.#nextEligibleAtSeconds = this.#nextEligibleAtSeconds;
		copy.#tickSeconds = this.#tickSeconds;
		return copy;
	}

	/** @returns Current EWMA tension in [0, 1]. */
	get tension(): number {
		return this.#tension;
	}

	/** @returns Whether the tracker currently considers tension low. */
	get lowTension(): boolean {
		return this.#lowTension;
	}

	/** @returns Tick when the current low-tension interval began. */
	get lowTensionSinceTick(): number {
		return this.#lowTensionSinceTick;
	}

	/** @returns Next global eligibility time in seconds (s). */
	get nextEligibleAtSeconds(): number {
		return this.#nextEligibleAtSeconds;
	}

	/** Returns a persisted per-event cooldown deadline for diagnostics and tests. */
	eventReadyAtSeconds(eventId: string): number | undefined {
		return this.#eventReadyAtSeconds.get(eventId);
	}

	/** Restores the persisted global event refractory deadline, in seconds (s). */
	restoreGlobalCooldown(readyAtSeconds: number): void {
		if (!Number.isFinite(readyAtSeconds) || readyAtSeconds < 0) {
			throw new RangeError("global cooldown readiness must be finite and non-negative");
		}
		this.#nextEligibleAtSeconds = Math.max(this.#nextEligibleAtSeconds, readyAtSeconds);
	}

	/**
	 * Restores a persisted per-event cooldown readiness time.
	 * @param eventId Stable dynamic-event identifier.
	 * @param readyAtSeconds Absolute campaign time when that event becomes eligible, in seconds (s).
	 * @returns Nothing; retains the later of the stored and restored readiness values.
	 * @throws RangeError for an empty ID or negative/non-finite time.
	 */
	restoreEventCooldown(eventId: string, readyAtSeconds: number): void {
		if (eventId.length === 0 || !Number.isFinite(readyAtSeconds) || readyAtSeconds < 0) {
			throw new RangeError("event cooldown requires a non-empty ID and non-negative finite time");
		}
		const existingReadyAt = this.#eventReadyAtSeconds.get(eventId) ?? NON_NEGATIVE_MINIMUM;
		this.#eventReadyAtSeconds.set(eventId, Math.max(existingReadyAt, readyAtSeconds));
	}

	/**
	 * Formula: k = 1 + alphaNotoriety*(notoriety/100) + alphaLevel*(level/100); Lambda = lambdaBase*deltaSeconds + lambda0*k*deltaSeconds^2/2, clamped to [0, lambdaMax*deltaSeconds].
	 * @param deltaSeconds Elapsed idle duration in seconds (s).
	 * @param notoriety Notoriety on a non-negative 0-to-100 scale (values above 100 remain valid).
	 * @param level Character or campaign level, non-negative.
	 * @returns Poisson cumulative intensity Lambda, a dimensionless expected event count, not a probability.
	 * @throws RangeError when any input is negative or non-finite.
	 */
	integratedHazard(deltaSeconds: number, notoriety: number, level: number): number {
		this.#validateHazardInputs(deltaSeconds, notoriety, level);
		const notorietyRatio = notoriety / PERCENT_SCALE;
		const levelRatio = level / PERCENT_SCALE;
		const notorietyContribution = this.#config.alphaNotoriety * notorietyRatio;
		const levelContribution = this.#config.alphaLevel * levelRatio;
		const growthMultiplier = 1 + notorietyContribution + levelContribution;
		const deltaSquared = deltaSeconds * deltaSeconds;
		const baselineCumulative = this.#config.lambdaBase * deltaSeconds;
		const growingCumulative =
			(this.#config.lambda0 * growthMultiplier * deltaSquared) /
			QUADRATIC_HAZARD_DIVISOR;
		const cumulative = baselineCumulative + growingCumulative;
		const maximumCumulative = this.#config.lambdaMax * deltaSeconds;
		const nonNegativeCumulative = Math.max(NON_NEGATIVE_MINIMUM, cumulative);
		const clampedCumulative = Math.min(maximumCumulative, nonNegativeCumulative);
		return clampedCumulative;
	}

	/**
	 * Formula: P(>=1 event in the elapsed interval) = 1 - exp(-Lambda(max(0, deltaSeconds-tMinSeconds))); this probability is invariant to tick rate.
	 * The hazard clock restarts at 0 once tMinSeconds elapses (rather than integrating the full idle duration), so lambdaMax's clamp does not saturate immediately and erase notoriety/level sensitivity at the eligibility boundary.
	 * Call once per tick with the true delta. NEVER multiply this probability by frame count.
	 * @param deltaSeconds True elapsed idle duration in seconds (s).
	 * @param notoriety Notoriety on a non-negative 0-to-100 scale.
	 * @param level Character or campaign level, non-negative.
	 * @returns Probability of one or more events in the elapsed interval, clamped to [0, 1].
	 */
	triggerProbability(deltaSeconds: number, notoriety: number, level: number): number {
		this.#validateHazardInputs(deltaSeconds, notoriety, level);
		if (deltaSeconds < this.#config.tMinSeconds) {
			return NON_NEGATIVE_MINIMUM;
		}
		const hazardIntervalSeconds = deltaSeconds - this.#config.tMinSeconds;
		const cumulativeHazard = this.integratedHazard(hazardIntervalSeconds, notoriety, level);
		const survivalProbability = Math.exp(-cumulativeHazard);
		const unboundedProbability = PROBABILITY_MAXIMUM - survivalProbability;
		const nonNegativeProbability = Math.max(NON_NEGATIVE_MINIMUM, unboundedProbability);
		const clampedProbability = Math.min(PROBABILITY_MAXIMUM, nonNegativeProbability);
		return clampedProbability;
	}

	/**
	 * Formula: effectiveGrowthRate = lambda0 * (1 + alphaNotoriety*(notoriety/100) + alphaLevel*(level/100)).
	 * @param notoriety Notoriety on a non-negative 0-to-100 scale.
	 * @param level Character or campaign level, non-negative.
	 * @returns Effective hazard growth rate in inverse seconds (1/s), for logging only.
	 */
	effectiveGrowthRate(notoriety: number, level: number): number {
		this.#validateHazardInputs(NON_NEGATIVE_MINIMUM, notoriety, level);
		const notorietyRatio = notoriety / PERCENT_SCALE;
		const levelRatio = level / PERCENT_SCALE;
		const notorietyContribution = this.#config.alphaNotoriety * notorietyRatio;
		const levelContribution = this.#config.alphaLevel * levelRatio;
		const growthMultiplier = 1 + notorietyContribution + levelContribution;
		const effectiveGrowthRate = this.#config.lambda0 * growthMultiplier;
		return effectiveGrowthRate;
	}

	/**
	 * Formula: EWMA = ewmaAlpha*rawTension + (1-ewmaAlpha)*previousTension; state transitions use enter/exit hysteresis and minDwellSeconds.
	 * @param rawTension Current normalized tension sample in [0, 1].
	 * @param nowTick Current non-negative tick.
	 * @param tickSeconds Duration represented by one tick, in seconds (s).
	 * @returns Nothing; updates smoothed tension and low-tension state.
	 * @throws RangeError when the sample, tick, or tick duration is invalid.
	 */
	updateTension(rawTension: number, nowTick: number, tickSeconds: number): void {
		this.#validateTick(nowTick);
		this.#validateTickSeconds(tickSeconds);
		if (!Number.isFinite(rawTension) || rawTension < 0 || rawTension > 1) {
			throw new RangeError("rawTension must be in [0, 1]");
		}
		const retainedWeight = 1 - this.#config.ewmaAlpha;
		const weightedRawTension = this.#config.ewmaAlpha * rawTension;
		const weightedPreviousTension = retainedWeight * this.#tension;
		const nextTension = weightedRawTension + weightedPreviousTension;
		const elapsedDwellTicks = Math.max(NON_NEGATIVE_MINIMUM, nowTick - this.#stateSinceTick);
		const elapsedDwellSeconds = elapsedDwellTicks * tickSeconds;
		const dwellElapsed = elapsedDwellSeconds >= this.#config.minDwellSeconds;
		const crossesEnterThreshold = nextTension >= this.#config.tensionEnter;
		const dropsBelowExitThreshold = nextTension < this.#config.tensionExit;
		const entersHighTension = this.#lowTension && crossesEnterThreshold && dwellElapsed;
		const entersLowTension = !this.#lowTension && dropsBelowExitThreshold && dwellElapsed;

		this.#tension = nextTension;
		this.#tickSeconds = tickSeconds;
		if (entersHighTension) {
			this.#lowTension = false;
			this.#stateSinceTick = nowTick;
		} else if (entersLowTension) {
			this.#lowTension = true;
			this.#lowTensionSinceTick = nowTick;
			this.#stateSinceTick = nowTick;
		}
	}

	/**
	 * Checks low-tension, minimum-idle, and global refractory eligibility.
	 * @param nowTick Current non-negative tick.
	 * @returns Whether the tracker is eligible to consider an event.
	 */
	isEligible(nowTick: number): boolean {
		this.#validateTick(nowTick);
		const nowSeconds = this.#secondsAtTick(nowTick);
		const idleStartTick = Math.max(this.#lowTensionSinceTick, this.#lastEventTick);
		const elapsedIdleTicks = Math.max(NON_NEGATIVE_MINIMUM, nowTick - idleStartTick);
		const idleSeconds = elapsedIdleTicks * this.#tickSeconds;
		const minimumIdleElapsed = idleSeconds >= this.#config.tMinSeconds;
		const refractoryElapsed = nowSeconds >= this.#nextEligibleAtSeconds;
		return this.#lowTension && minimumIdleElapsed && refractoryElapsed;
	}

	/**
	 * Applies the idle hazard, event predicates, per-event cooldown, then weighted selection.
	 * @param nowTick Current non-negative tick.
	 * @param notoriety Current notoriety value.
	 * @param level Current level for event predicates.
	 * @param candidates Candidate dynamic events.
	 * @param rng Injected random source returning values in [0, 1).
	 * @param predicateContext Optional scene tags and active fact IDs for candidate predicates.
	 * @returns Selected event, or null when ineligible, not triggered, or no candidate is eligible.
	 * @throws RangeError when input values or RNG samples are invalid.
	 */
	maybeTrigger(
		nowTick: number,
		notoriety: number,
		level: number,
		candidates: DynamicEvent[],
		rng: () => number,
		predicateContext: EventPredicateContext = {},
	): DynamicEvent | null {
		this.#validateTick(nowTick);
		this.#validateHazardInputs(NON_NEGATIVE_MINIMUM, notoriety, level);
		if (!this.isEligible(nowTick)) {
			return null;
		}
		if (typeof rng !== "function") {
			throw new TypeError("An injected RNG function is required");
		}

		const idleStartTick = Math.max(this.#lowTensionSinceTick, this.#lastEventTick);
		const idleTicks = Math.max(NON_NEGATIVE_MINIMUM, nowTick - idleStartTick);
		const deltaSeconds = idleTicks * this.#tickSeconds;
		const probabilityScale = predicateContext.probabilityScale ?? 1;
		if (!Number.isFinite(probabilityScale)) {
			throw new RangeError("probabilityScale must be finite");
		}
		const unscaledProbability = this.triggerProbability(deltaSeconds, notoriety, level);
		const probability = Math.max(
			NON_NEGATIVE_MINIMUM,
			Math.min(PROBABILITY_MAXIMUM, unscaledProbability * probabilityScale),
		);
		const occurrenceSample = rng();
		this.#validateRandomSample(occurrenceSample);
		if (occurrenceSample >= probability) {
			return null;
		}

		const eligibleCandidates = candidates
			.filter((event) => this.#passesPredicates(event, nowTick, level, predicateContext))
			.map((event) => {
				const modifier = predicateContext.weightModifier?.(event) ?? 1;
				const effectiveWeight = event.weight * modifier;
				return { event, effectiveWeight };
			})
			.filter(({ effectiveWeight }) => Number.isFinite(effectiveWeight) && effectiveWeight > 0)
			.sort((a, b) => compareIds(a.event.id, b.event.id));
		const totalWeight = eligibleCandidates.reduce((sum, candidate) => sum + candidate.effectiveWeight, 0);
		if (eligibleCandidates.length === 0 || !Number.isFinite(totalWeight) || totalWeight <= 0) {
			return null;
		}

		const selectionSample = rng();
		this.#validateRandomSample(selectionSample);
		const weightedSelection = selectionSample * totalWeight;
		let cumulativeWeight = 0;
		let selectedCandidate: (typeof eligibleCandidates)[number] | undefined;
		for (const candidate of eligibleCandidates) {
			cumulativeWeight += candidate.effectiveWeight;
			if (weightedSelection < cumulativeWeight) {
				selectedCandidate = candidate;
				break;
			}
		}
		const eventToReturn = (selectedCandidate ?? eligibleCandidates[eligibleCandidates.length - 1]).event;
		this.#lastEventTick = nowTick;
		const selectedAtSeconds = this.#secondsAtTick(nowTick);
		this.#eventReadyAtSeconds.set(
			eventToReturn.id,
			selectedAtSeconds + eventToReturn.cooldownSeconds,
		);
		return {
			...eventToReturn,
			requiredTags: [...eventToReturn.requiredTags],
			forbiddenFactIds: [...eventToReturn.forbiddenFactIds],
		};
	}

	/**
	 * Checks whether an event still satisfies level, tag, fact, weight, and cooldown predicates.
	 * @param event Event to revalidate.
	 * @param nowTick Current non-negative tick.
	 * @param level Current level.
	 * @param predicateContext Optional scene tags and active fact IDs.
	 * @returns Whether this exact event can currently be delivered.
	 */
	isEventDeliverable(
		event: DynamicEvent,
		nowTick: number,
		level: number,
		predicateContext: EventPredicateContext = {},
	): boolean {
		this.#validateTick(nowTick);
		if (!Number.isFinite(level) || level < 0) {
			throw new RangeError("level must be finite and non-negative");
		}
		return this.#passesPredicates(event, nowTick, level, predicateContext);
	}

	/** Applies the shared level, scene, fact, weight, and per-event cooldown predicates. */
	#passesPredicates(
		event: DynamicEvent,
		nowTick: number,
		level: number,
		predicateContext: EventPredicateContext,
	): boolean {
		if (event.minLevel > level || event.weight <= 0 || !Number.isFinite(event.weight)) {
			return false;
		}
		const activeTags = new Set(predicateContext.tags ?? []);
		if (!event.requiredTags.every((tag) => activeTags.has(tag))) {
			return false;
		}
		const activeFactIds = new Set(predicateContext.activeFactIds ?? []);
		if (event.forbiddenFactIds.some((factId) => activeFactIds.has(factId))) {
			return false;
		}
		const readyAtSeconds = this.#eventReadyAtSeconds.get(event.id);
		return readyAtSeconds === undefined || this.#secondsAtTick(nowTick) >= readyAtSeconds;
	}

	/**
	 * Formula: nextEligibleAtSeconds = nowSeconds + refractoryBaseSeconds*intensity; restarts low-tension idle at the resolution tick.
	 * @param nowTick Current non-negative tick.
	 * @param tickSeconds Duration represented by one tick, in seconds (s).
	 * @param intensity1to5 Resolved event intensity from 1 through 5.
	 * @returns Nothing; updates global refractory and idle-window state.
	 * @throws RangeError when time or intensity values are invalid.
	 */
	onEventResolved(nowTick: number, tickSeconds: number, intensity1to5: 1 | 2 | 3 | 4 | 5): void {
		this.#validateTick(nowTick);
		this.#validateTickSeconds(tickSeconds);
		if (![1, 2, 3, 4, 5].includes(intensity1to5)) {
			throw new RangeError("intensity1to5 must be an integer from 1 through 5");
		}
		const nowSeconds = nowTick * tickSeconds;
		const refractoryDurationSeconds = this.#config.refractoryBaseSeconds * intensity1to5;
		const nextEligibleAtSeconds = nowSeconds + refractoryDurationSeconds;
		if (!Number.isFinite(nextEligibleAtSeconds)) {
			throw new RangeError("refractory eligibility time must be finite");
		}
		this.#tickSeconds = tickSeconds;
		this.#lastEventTick = nowTick;
		this.#lowTensionSinceTick = nowTick;
		this.#nextEligibleAtSeconds = nextEligibleAtSeconds;
	}

	/** Commits a previously previewed event to the in-memory tracker after external persistence succeeds. */
	recordTriggeredEvent(event: DynamicEvent, nowTick: number, tickSeconds: number): void {
		this.#validateTick(nowTick);
		this.#validateTickSeconds(tickSeconds);
		const readyAtSeconds = nowTick * tickSeconds + event.cooldownSeconds;
		if (!Number.isFinite(readyAtSeconds)) {
			throw new RangeError("event cooldown readiness time must be finite");
		}
		this.#tickSeconds = tickSeconds;
		this.#lastEventTick = nowTick;
		this.#eventReadyAtSeconds.set(event.id, readyAtSeconds);
		this.onEventResolved(nowTick, tickSeconds, event.baseIntensity);
	}

	/** Validates all inputs used by the hazard-rate formula. */
	#validateHazardInputs(deltaSeconds: number, notoriety: number, level: number): void {
		for (const [label, value] of [
			["deltaSeconds", deltaSeconds],
			["notoriety", notoriety],
			["level", level],
		] as const) {
			if (!Number.isFinite(value) || value < 0) {
				throw new RangeError(`${label} must be finite and non-negative`);
			}
		}
	}

	/** Validates tension configuration and its hysteresis ordering. */
	#validateConfig(config: TensionConfig): void {
		const configValues: Array<[keyof TensionConfig, number]> = [
			["lambdaBase", config.lambdaBase],
			["lambda0", config.lambda0],
			["alphaNotoriety", config.alphaNotoriety],
			["alphaLevel", config.alphaLevel],
			["tMinSeconds", config.tMinSeconds],
			["refractoryBaseSeconds", config.refractoryBaseSeconds],
			["lambdaMax", config.lambdaMax],
			["tensionEnter", config.tensionEnter],
			["tensionExit", config.tensionExit],
			["minDwellSeconds", config.minDwellSeconds],
			["ewmaAlpha", config.ewmaAlpha],
		];
		for (const [label, value] of configValues) {
			if (!Number.isFinite(value) || value < 0) {
				throw new RangeError(`${label} must be finite and non-negative`);
			}
		}
		if (
			config.tensionEnter > 1 ||
			config.tensionExit > 1 ||
			config.tensionExit >= config.tensionEnter ||
			config.ewmaAlpha <= 0 ||
			config.ewmaAlpha > 1
		) {
			throw new RangeError("tension thresholds or ewmaAlpha are outside their valid ranges");
		}
	}

	/** Validates a non-negative tick count. */
	#validateTick(nowTick: number): void {
		if (!Number.isFinite(nowTick) || nowTick < 0) {
			throw new RangeError("nowTick must be finite and non-negative");
		}
	}

	/** Validates a positive seconds-per-tick duration. */
	#validateTickSeconds(tickSeconds: number): void {
		if (!Number.isFinite(tickSeconds) || tickSeconds <= 0) {
			throw new RangeError("tickSeconds must be finite and positive");
		}
	}

	/** Converts a tick count to elapsed seconds. */
	#secondsAtTick(nowTick: number): number {
		const seconds = nowTick * this.#tickSeconds;
		if (!Number.isFinite(seconds)) {
			throw new RangeError("tick time must convert to finite seconds");
		}
		return seconds;
	}

	/** Validates an injected random sample in [0, 1). */
	#validateRandomSample(sample: number): void {
		if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
			throw new RangeError("RNG must return a finite value in [0, 1)");
		}
	}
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