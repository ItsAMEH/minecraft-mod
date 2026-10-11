// src/__tests__/narrative/tension/tracker.test.ts
import { describe, expect, it } from "vitest";
import { type DynamicEvent } from "@/lib/narrative/events/registry";
import { DEFAULT_TENSION_CONFIG, type TensionConfig } from "@/lib/narrative/tension/config";
import { TensionTracker } from "@/lib/narrative/tension/tracker";

/** Creates a tracker with a targeted test configuration. */
function createTracker(config: TensionConfig = DEFAULT_TENSION_CONFIG): TensionTracker {
	return new TensionTracker(config);
}

/** Creates a weighted event fixture. */
function makeEvent(id: string, overrides: Partial<DynamicEvent> = {}): DynamicEvent {
	return {
		id,
		category: "omen",
		minLevel: 0,
		baseIntensity: 1,
		requiredTags: [],
		forbiddenFactIds: [],
		promptFragment: id,
		weight: 1,
		cooldownSeconds: 0,
		...overrides,
	};
}

describe("TensionTracker", () => {
	it("returns probability zero while idle time is below tMinSeconds", () => {
		const tracker = createTracker();

		expect(tracker.triggerProbability(179.999, 50, 5)).toBe(0);
	});

	it("increases probability with idle time, notoriety, and level", () => {
		const tracker = createTracker();
		const idleProbabilities = [181, 220, 300].map((seconds) =>
			tracker.triggerProbability(seconds, 50, 5),
		);
		const notorietyProbabilities = [0, 50, 100].map((notoriety) =>
			tracker.triggerProbability(181, notoriety, 5),
		);
		const levelProbabilities = [0, 10, 100].map((level) =>
			tracker.triggerProbability(181, 50, level),
		);

		expect(idleProbabilities[0]).toBeLessThan(idleProbabilities[1]);
		expect(idleProbabilities[1]).toBeLessThan(idleProbabilities[2]);
		expect(notorietyProbabilities[0]).toBeLessThan(notorietyProbabilities[1]);
		expect(notorietyProbabilities[1]).toBeLessThan(notorietyProbabilities[2]);
		expect(levelProbabilities[0]).toBeLessThan(levelProbabilities[1]);
		expect(levelProbabilities[1]).toBeLessThan(levelProbabilities[2]);
	});

	it("keeps probability at or below one for extreme inputs", () => {
		const tracker = createTracker();

		expect(tracker.triggerProbability(1e100, 1e100, 1e100)).toBeLessThanOrEqual(1);
	});

	it("clamps integrated hazard to lambdaMax times elapsed seconds", () => {
		const tracker = createTracker();

		expect(tracker.integratedHazard(100, 0, 0)).toBeCloseTo(
			DEFAULT_TENSION_CONFIG.lambdaMax * 100,
		);
	});

	it("moves eligibility forward after resolution without storing negative values", () => {
		const tracker = createTracker();
		tracker.onEventResolved(200, 0.5, 3);

		expect(tracker.nextEligibleAtSeconds).toBe(280);
		expect(tracker.isEligible(200)).toBe(false);
		expect(tracker.lowTensionSinceTick).toBe(200);
		expect(tracker.nextEligibleAtSeconds).toBeGreaterThanOrEqual(0);
		expect(tracker.lowTensionSinceTick).toBeGreaterThanOrEqual(0);
	});

	it("restores the global refractory window after tracker reconstruction", () => {
		const tracker = createTracker();
		tracker.restoreGlobalCooldown(300);
		tracker.updateTension(0, 250, 1);

		expect(tracker.nextEligibleAtSeconds).toBe(300);
		expect(tracker.isEligible(250)).toBe(false);
		expect(tracker.isEligible(300)).toBe(true);
		expect(() => tracker.restoreGlobalCooldown(-1)).toThrow(RangeError);
	});

	it("uses EWMA hysteresis and requires dwell before either state flip", () => {
		const tracker = createTracker({ ...DEFAULT_TENSION_CONFIG, ewmaAlpha: 1, minDwellSeconds: 10 });
		tracker.updateTension(1, 0, 1);
		expect(tracker.lowTension).toBe(true);
		tracker.updateTension(1, 10, 1);
		expect(tracker.lowTension).toBe(false);
		tracker.updateTension(0, 11, 1);
		expect(tracker.lowTension).toBe(false);
		tracker.updateTension(0, 20, 1);
		expect(tracker.lowTension).toBe(true);
		expect(tracker.lowTensionSinceTick).toBe(20);
	});

	it("fires the same event sequence at 60 Hz, 10 Hz, and 0.5 Hz", () => {
		const events = [makeEvent("ALPHA"), makeEvent("BETA")];
		const simulate = (ticksPerSecond: number): string[] => {
			const tracker = createTracker();
			const tickSeconds = 1 / ticksPerSecond;
			const totalTicks = 1000 * ticksPerSecond;
			const firedEvents: string[] = [];
			const rng = (): number => 0.5;

			for (let nowTick = 0; nowTick <= totalTicks; nowTick += 1) {
				tracker.updateTension(0, nowTick, tickSeconds);
				const event = tracker.maybeTrigger(nowTick, 25, 3, events, rng);
				if (event) {
					firedEvents.push(event.id);
					tracker.onEventResolved(nowTick, tickSeconds, event.baseIntensity);
				}
			}
			return firedEvents;
		};

		expect(simulate(60)).toEqual(simulate(10));
		expect(simulate(10)).toEqual(simulate(0.5));
		expect(simulate(60).length).toBeGreaterThan(0);
	});

	it("applies event tags, active facts, and per-event cooldown before weighted selection", () => {
		const tracker = createTracker();
		const nowTick = 210;
		const tickSeconds = 1;
		tracker.updateTension(0, nowTick, tickSeconds);
		const taggedEvent = makeEvent("TAGGED", {
			requiredTags: ["storm"],
			forbiddenFactIds: ["SAFE_HARBOR"],
			cooldownSeconds: 400,
		});
		const rng = (): number => 0;
		const first = tracker.maybeTrigger(nowTick, 50, 5, [taggedEvent], rng, {
			tags: ["storm"],
			activeFactIds: [],
		});
		expect(first?.id).toBe("TAGGED");
		tracker.onEventResolved(nowTick, tickSeconds, 1);
		const duringCooldown = tracker.maybeTrigger(nowTick + 300, 50, 5, [taggedEvent], rng, {
			tags: ["storm"],
			activeFactIds: [],
		});
		expect(duringCooldown).toBeNull();
	});

	it("restores persisted event cooldowns and rejects negative readiness times", () => {
		const tracker = createTracker();
		const event = makeEvent("RESTORED", { cooldownSeconds: 60 });
		tracker.restoreEventCooldown(event.id, 300);
		tracker.updateTension(0, 0, 1);

		expect(tracker.maybeTrigger(181, 50, 5, [event], () => 0)).toBeNull();
		expect(() => tracker.restoreEventCooldown("BAD", -1)).toThrow(RangeError);
	});

	it("excludes candidates with zero effective weight without drawing a selection sample", () => {
		const tracker = createTracker();
		tracker.updateTension(0, 210, 1);
		let rngCalls = 0;
		const result = tracker.maybeTrigger(
			210,
			50,
			5,
			[makeEvent("OMEN")],
			() => {
				rngCalls += 1;
				return 0;
			},
			{ weightModifier: () => 0 },
		);

		expect(result).toBeNull();
		expect(rngCalls).toBe(1);
	});

	it("scales trigger probability and never triggers at a zero scale", () => {
		const event = makeEvent("OMEN");
		const zeroScale = createTracker();
		zeroScale.updateTension(0, 210, 1);
		expect(zeroScale.maybeTrigger(210, 50, 5, [event], () => 0, { probabilityScale: 0 })).toBeNull();

		const defaultScale = createTracker();
		const explicitScale = createTracker();
		defaultScale.updateTension(0, 210, 1);
		explicitScale.updateTension(0, 210, 1);
		expect(explicitScale.maybeTrigger(210, 50, 5, [event], () => 0, { probabilityScale: 1 }))
			.toEqual(defaultScale.maybeTrigger(210, 50, 5, [event], () => 0));
	});

	it("revalidates event level, tags, facts, and cooldowns before delivery", () => {
		const tracker = createTracker();
		const event = makeEvent("OMEN", {
			minLevel: 2,
			requiredTags: ["night"],
			forbiddenFactIds: ["SAFE"],
			cooldownSeconds: 60,
		});
		const predicateContext = { tags: ["night"], activeFactIds: [] };

		expect(tracker.isEventDeliverable(event, 0, 3, predicateContext)).toBe(true);
		expect(tracker.isEventDeliverable(event, 0, 1, predicateContext)).toBe(false);
		expect(tracker.isEventDeliverable(event, 0, 3, { tags: [], activeFactIds: [] })).toBe(false);
		expect(tracker.isEventDeliverable(event, 0, 3, { tags: ["night"], activeFactIds: ["SAFE"] })).toBe(false);
		tracker.restoreEventCooldown(event.id, 10);
		tracker.updateTension(0, 0, 1);
		expect(tracker.isEventDeliverable(event, 9, 3, predicateContext)).toBe(false);
		expect(tracker.isEventDeliverable(event, 10, 3, predicateContext)).toBe(true);
	});
});