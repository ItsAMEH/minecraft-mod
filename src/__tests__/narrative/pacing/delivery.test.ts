import { describe, expect, it } from "vitest";
import { EventRegistry, type DynamicEvent } from "@/lib/narrative/events/registry";
import { DEFAULT_TENSION_CONFIG } from "@/lib/narrative/tension/config";
import { TensionTracker } from "@/lib/narrative/tension/tracker";
import { inferBeat, type BeatInference } from "@/lib/narrative/pacing/beat";
import { createPacingConfig } from "@/lib/narrative/pacing/config";
import { decideEventDelivery, eventGate } from "@/lib/narrative/pacing/delivery";
import { advancePacing, createInitialPacingState, type PacingState } from "@/lib/narrative/pacing/state";
import { buildNarrativeContextTags, type ContextTagMessage } from "@/lib/narrative/pacing/context-tags";

const event: DynamicEvent = {
	id: "event-omen",
	category: "omen",
	minLevel: 0,
	baseIntensity: 1,
	requiredTags: [],
	forbiddenFactIds: [],
	promptFragment: "A distant bell rings.",
	weight: 1,
	cooldownSeconds: 0,
};

function makeTracker(nowTick: number): TensionTracker {
	const tracker = new TensionTracker({
		...DEFAULT_TENSION_CONFIG,
		lambdaBase: 1,
		lambda0: 0,
		tMinSeconds: 0,
		refractoryBaseSeconds: 0,
		lambdaMax: 1,
		minDwellSeconds: 0,
	});
	tracker.updateTension(0, nowTick, 1);
	return tracker;
}

function makeState(phase: PacingState["phase"] = "BUILD_UP"): PacingState {
	return {
		...createInitialPacingState(),
		phase,
		storyTurn: 10,
		phaseSinceStoryTurn: 0,
	};
}

describe("pacing event delivery", () => {
	it("applies phase role, intensity, gap, and restricted probability gates", () => {
		const config = createPacingConfig({
			minTurnsBetweenEvents: 6,
			rampTurns: 6,
			buildUpBaseIntensity: 2,
			restrictedProbabilityScale: 0.5,
			restrictedMaxIntensity: 1,
		});
		const beat: BeatInference = { beat: "UNKNOWN", permission: "RESTRICTED", reasons: [] };
		const gate = eventGate(makeState(), beat, { lowTension: true }, config);

		expect(gate).toMatchObject({
			minGapSatisfied: true,
			phaseAllowsEvents: true,
			maxIntensity: 1,
			probabilityScale: 0.125,
		});
		expect(eventGate(
			{ ...makeState("PEAK"), lastEventStoryTurn: 10 },
			{ beat: "TRAVEL", permission: "OPEN", reasons: [] },
			{ lowTension: true },
			config,
		).probabilityScale).toBe(0);
	});

	it("defers protected events, redelivers them without a new random roll, and expires them", () => {
		const config = createPacingConfig({
			buildUpBaseIntensity: 2,
			minTurnsBetweenEvents: 1,
			pendingEventTtlTurns: 3,
		});
		const state = makeState();
		const protectedBeat: BeatInference = { beat: "PLOT_POINT", permission: "PROTECTED", reasons: [] };
		const first = decideEventDelivery({
			state,
			beat: protectedBeat,
			tracker: makeTracker(200),
			eligibleEvents: [event],
			nowTick: 200,
			notoriety: 0,
			level: 1,
			predicateContext: {},
			rng: () => 0,
		}, config);

		expect(first.action).toBe("DEFER");
		expect(first.event).toBeNull();
		expect(first.nextPending?.event.id).toBe(event.id);

		const noRoll = () => {
			throw new Error("pending delivery must not roll for another event");
		};
		const redelivery = decideEventDelivery({
			state: { ...state, storyTurn: state.storyTurn + 1, pending: first.nextPending },
			beat: { beat: "TRAVEL", permission: "OPEN", reasons: [] },
			tracker: makeTracker(201),
			eligibleEvents: [event],
			nowTick: 201,
			notoriety: 0,
			level: 1,
			predicateContext: {},
			rng: noRoll,
		}, config);
		expect(redelivery).toEqual({ action: "DELIVER", event, nextPending: null });

		const expired = decideEventDelivery({
			state: {
				...state,
				storyTurn: first.nextPending!.expiresAtStoryTurn - 1,
				pending: first.nextPending,
			},
			beat: { beat: "TRAVEL", permission: "OPEN", reasons: [] },
			tracker: makeTracker(202),
			eligibleEvents: [],
			nowTick: 202,
			notoriety: 0,
			level: 1,
			predicateContext: {},
			rng: noRoll,
		}, config);
		expect(expired).toEqual({ action: "NONE", event: null, nextPending: null });
	});

	it("does not roll while the beat is active or after an action is rejected", () => {
		const config = createPacingConfig({ minTurnsBetweenEvents: 1 });
		let calls = 0;
		const rng = () => {
			calls += 1;
			return 0;
		};
		const base = {
			state: makeState(),
			tracker: makeTracker(200),
			eligibleEvents: [event],
			nowTick: 200,
			notoriety: 0,
			level: 1,
			predicateContext: {},
			rng,
		};
		expect(decideEventDelivery({
			...base,
			beat: { beat: "ACTION", permission: "ACTIVE", reasons: [] },
		}, config).action).toBe("NONE");
		expect(decideEventDelivery({
			...base,
			beat: { beat: "TRAVEL", permission: "OPEN", reasons: [] },
			actionRejected: true,
		}, config).action).toBe("NONE");
		expect(calls).toBe(0);
	});

	it("runs a deterministic 300-turn scripted story without violating pacing guarantees", async () => {
		const registry = new EventRegistry();
		const categories: DynamicEvent["category"][] = [
			"combat",
			"complication",
			"environmental",
			"omen",
			"social",
			"discovery",
			"opportunity",
		];
		const events = categories.map((category, index): DynamicEvent => ({
			...event,
			id: `event-${category}`,
			category,
			baseIntensity: 1,
			weight: 1 + (index % 2),
		}));
		for (const candidate of events) {
			await registry.register(candidate);
		}

		const run = async (seed: number): Promise<string[]> => {
			let randomState = seed >>> 0;
			let randomCall = 0;
			const rng = () => {
				randomCall += 1;
				if (randomCall % 2 === 1) {
					return 0;
				}
				randomState = (1664525 * randomState + 1013904223) >>> 0;
				return randomState / 0x1_0000_0000;
			};
			const config = createPacingConfig({
				minTurnsBetweenEvents: 2,
				rampTurns: 2,
				minRelaxationTurns: 3,
				releaseTurns: 3,
				pendingEventTtlTurns: 4,
				buildUpBaseIntensity: 2,
				plotFactWeightMin: 90,
			});
			const tracker = makeTracker(0);
			const delivered: Array<{ id: string; category: string; turn: number }> = [];
			const phaseSequence: PacingState["phase"][] = [];
			const phaseBeforeTurn: PacingState["phase"][] = [];
			const deferred: Array<{ id: string; armedAtStoryTurn: number; result: "pending" | "delivered" | "dropped" }> = [];
			const messages: ContextTagMessage[] = [];
			let state = createInitialPacingState();
			const turnSeconds = 250;
			for (let turn = 1; turn <= 300; turn += 1) {
				const isCombatTurn = turn % 40 === 20 || turn % 40 === 21;
				const encounterState = isCombatTurn ? "IN_COMBAT" : "OUT_OF_COMBAT";
				const isPlotReveal = turn % 31 === 0;
				const tags = buildNarrativeContextTags(messages, encounterState);
				const tick = turn * turnSeconds;
				tracker.updateTension(isCombatTurn ? 1 : 0, tick, 1);
				const beat = inferBeat({
					tags,
					location: "Road",
					entities: ["Party"],
					timePhase: "day",
					inputType: "WRITTEN_NARRATIVE",
					newFacts: isPlotReveal ? [{ id: `PLOT_${turn}`, priorityWeight: 100 }] : [],
					resolvedFacts: [],
					previous: {
						location: state.lastLocation,
						recentBeats: state.recentBeats,
						recentEntitySets: state.recentEntitySets,
						lastProtectedTick: state.lastPlotProtectedStoryTurn,
						storyTurn: state.storyTurn + 1,
						lastEstablishingStoryTurn: state.lastEstablishingStoryTurn,
						lastEstablishingBeat: state.lastEstablishingBeat,
					},
					tracker: { tension: tracker.tension, lowTension: tracker.lowTension },
					signalsAvailable: true,
				}, config);
				const trackerPreview = tracker.clone();
				const eligibleEvents = await registry.eligible(5, tags, []);
				const decision = decideEventDelivery({
					state,
					beat,
					tracker: trackerPreview,
					eligibleEvents,
					nowTick: tick,
					notoriety: 25,
					level: 5,
					predicateContext: { tags, activeFactIds: [] },
					rng,
				}, config);
				phaseBeforeTurn.push(state.phase);
				if (decision.action === "DELIVER" && decision.event) {
					expect(["PROTECTED", "ACTIVE"]).not.toContain(beat.permission);
					const lastDelivered = delivered.at(-1);
					if (lastDelivered) {
						expect(turn - lastDelivered.turn).toBeGreaterThanOrEqual(config.minTurnsBetweenEvents);
					}
					delivered.push({ id: decision.event.id, category: decision.event.category, turn });
					tracker.recordTriggeredEvent(decision.event, tick, 1);
				}
				if (decision.nextPending && state.pending === null) {
					expect(beat.permission).toBe("PROTECTED");
					deferred.push({
						id: decision.nextPending.event.id,
						armedAtStoryTurn: decision.nextPending.armedAtStoryTurn,
						result: "pending",
					});
				} else if (state.pending !== null) {
					const deferredEvent = deferred.find((item) =>
						item.result === "pending" &&
						item.id === state.pending?.event.id &&
						item.armedAtStoryTurn === state.pending.armedAtStoryTurn
					);
					if (deferredEvent && decision.action === "DELIVER") {
						expect(deferredEvent.result).toBe("pending");
						expect(state.storyTurn + 1 - deferredEvent.armedAtStoryTurn)
							.toBeLessThanOrEqual(config.pendingEventTtlTurns);
						deferredEvent.result = "delivered";
					} else if (deferredEvent && decision.nextPending === null) {
						expect(state.storyTurn + 1 - deferredEvent.armedAtStoryTurn)
							.toBeLessThanOrEqual(config.pendingEventTtlTurns);
						deferredEvent.result = "dropped";
					}
				}
				const priorPhase = state.phase;
				state = {
					...advancePacing(state, {
						beat,
						tension: tracker.tension,
						lowTension: tracker.lowTension,
						deliveredEvent: decision.event
							? {
								id: decision.event.id,
								category: decision.event.category,
								intensity: decision.event.baseIntensity,
							}
							: null,
						resolvedPlotThisTurn: false,
						location: "Road",
						entities: ["Party"],
					}, config),
					pending: decision.nextPending,
				};
				messages.push({ role: "user" });
				if (turn % 17 === 0) {
					messages.push({ role: "npc", speakerName: "Mira" });
				}
				messages.push({ role: "ai" });
				const allowed = priorPhase === state.phase || (
					(priorPhase === "RELAXATION" && state.phase === "BUILD_UP") ||
					(priorPhase === "BUILD_UP" && ["PEAK", "RELAXATION"].includes(state.phase)) ||
					(priorPhase === "PEAK" && state.phase === "RELEASE") ||
					(priorPhase === "RELEASE" && state.phase === "RELAXATION")
				);
				expect(allowed).toBe(true);
				phaseSequence.push(state.phase);
			}

			expect(phaseSequence).toHaveLength(300);
			expect(delivered.length).toBeGreaterThan(0);
			const categoryCounts = new Map<string, number>();
			for (const item of delivered) {
				categoryCounts.set(item.category, (categoryCounts.get(item.category) ?? 0) + 1);
			}
			expect(categoryCounts.size).toBeGreaterThanOrEqual(5);
			for (const count of categoryCounts.values()) {
				expect(count / delivered.length).toBeLessThanOrEqual(0.4);
			}
			for (let index = 1; index < delivered.length; index += 1) {
				const prior = delivered[index - 1];
				const current = delivered[index];
				const currentPhase = phaseBeforeTurn[current.turn - 1];
				const gate = eventGate(
					{ ...createInitialPacingState(), phase: currentPhase, storyTurn: current.turn - 1 },
					{ beat: "TRAVEL", permission: "OPEN", reasons: [] },
					{ lowTension: true },
					config,
				);
				const candidates = events.filter((candidate) =>
					gate.allowedRoles.has(config.categoryRoles[candidate.category]) &&
					candidate.baseIntensity <= gate.maxIntensity
				);
				if (prior.category === current.category && candidates.some((candidate) => candidate.category !== prior.category)) {
					throw new Error("A category repeated while another eligible category was available");
				}
			}
			expect(state.pending).toBeNull();
			expect(deferred.every((item) => item.result !== "pending")).toBe(true);
			for (const item of deferred) {
				if (item.result === "delivered") {
					expect(delivered.filter((entry) => entry.id === item.id).length).toBeGreaterThan(0);
				}
			}
			return delivered.map(({ id }) => id);
		};

		expect(await run(0x5eed)).toEqual(await run(0x5eed));
	});

	it("leaves relaxation and delivers events in a 300-turn calm/combat-only story", () => {
		const config = createPacingConfig({
			minTurnsBetweenEvents: 1,
			rampTurns: 1,
			minRelaxationTurns: 4,
			releaseTurns: 3,
			stallEventsInBuildUp: 1,
			buildUpBaseIntensity: 1,
		});
		const livenessCategories: DynamicEvent["category"][] = ["omen", "complication", "environmental", "social"];
		const livenessEvents = livenessCategories.map(
			(category, index) => ({
				...event,
				id: `liveness-event-${index}`,
				category,
			}),
		);
		const tracker = makeTracker(0);
		const deliveredTurns: number[] = [];
		let state = createInitialPacingState();
		let calmTurnsInRelaxation = 0;
		let buildUpReachedAfterCalmTurns: number | null = null;

		for (let turn = 1; turn <= 300; turn += 1) {
			const isCombatTurn = turn % 40 === 20 || turn % 40 === 21;
			const tags = buildNarrativeContextTags(
				[],
				isCombatTurn ? "IN_COMBAT" : "OUT_OF_COMBAT",
			);
			expect(tags.length === 0 || (tags.length === 1 && tags[0] === "combat")).toBe(true);
			const tick = turn * 250;
			tracker.updateTension(isCombatTurn ? 1 : 0, tick, 1);
			const beat = inferBeat({
				tags,
				location: "Road",
				entities: [],
				timePhase: "day",
				inputType: "WRITTEN_NARRATIVE",
				newFacts: [],
				resolvedFacts: [],
				previous: {
					location: state.lastLocation,
					recentBeats: state.recentBeats,
					recentEntitySets: state.recentEntitySets,
					lastProtectedTick: state.lastPlotProtectedStoryTurn,
					storyTurn: state.storyTurn + 1,
					lastEstablishingStoryTurn: state.lastEstablishingStoryTurn,
					lastEstablishingBeat: state.lastEstablishingBeat,
				},
				tracker: { tension: tracker.tension, lowTension: tracker.lowTension },
				signalsAvailable: true,
			}, config);
			const decision = decideEventDelivery({
				state,
				beat,
				tracker: tracker.clone(),
				eligibleEvents: livenessEvents,
				nowTick: tick,
				notoriety: 25,
				level: 5,
				predicateContext: { tags, activeFactIds: [] },
				rng: () => 0,
			}, config);
			if (decision.event) {
				expect(isCombatTurn).toBe(false);
				deliveredTurns.push(turn);
				tracker.recordTriggeredEvent(decision.event, tick, 1);
			}

			const priorPhase = state.phase;
			state = {
				...advancePacing(state, {
					beat,
					tension: tracker.tension,
					lowTension: tracker.lowTension,
					deliveredEvent: decision.event
						? { id: decision.event.id, category: decision.event.category, intensity: decision.event.baseIntensity }
						: null,
					resolvedPlotThisTurn: false,
					location: "Road",
					entities: [],
				}, config),
				pending: decision.nextPending,
			};
			if (priorPhase === "RELAXATION") {
				if (tags.length === 0) {
					calmTurnsInRelaxation += 1;
				}
				if (state.phase === "BUILD_UP" && buildUpReachedAfterCalmTurns === null) {
					buildUpReachedAfterCalmTurns = calmTurnsInRelaxation;
				}
				if (state.phase === "RELAXATION") {
					expect(calmTurnsInRelaxation).toBeLessThanOrEqual(config.minRelaxationTurns + 1);
				} else {
					calmTurnsInRelaxation = 0;
				}
			} else if (state.phase === "RELAXATION") {
				calmTurnsInRelaxation = 0;
			}
		}

		expect(buildUpReachedAfterCalmTurns).not.toBeNull();
		expect(buildUpReachedAfterCalmTurns).toBeLessThanOrEqual(config.minRelaxationTurns + 1);
		expect(deliveredTurns.length).toBeGreaterThanOrEqual(3);
	});
});
