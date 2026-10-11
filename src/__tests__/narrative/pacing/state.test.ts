import { describe, expect, it } from "vitest";
import { createPacingConfig } from "@/lib/narrative/pacing/config";
import { advancePacing, createInitialPacingState, parsePacingState } from "@/lib/narrative/pacing/state";
import type { BeatInference } from "@/lib/narrative/pacing/beat";

const openBeat: BeatInference = { beat: "TRAVEL", permission: "OPEN", reasons: [] };
const activeBeat: BeatInference = { beat: "ACTION", permission: "ACTIVE", reasons: [] };

describe("pacing state", () => {
	it("creates a calm initial state and recovers invalid persisted JSON", () => {
		expect(createInitialPacingState().phase).toBe("RELAXATION");
		expect(parsePacingState({ phase: "impossible" })).toEqual(createInitialPacingState());
	});

	it("advances through relaxation, build-up, peak, release, and relaxation", () => {
		const config = createPacingConfig({ minRelaxationTurns: 2, releaseTurns: 2 });
		const initial = createInitialPacingState();
		const first = advancePacing(initial, {
			beat: openBeat,
			tension: 0,
			lowTension: true,
			deliveredEvent: null,
			resolvedPlotThisTurn: false,
		}, config);
		expect(first.phase).toBe("RELAXATION");

		const build = advancePacing(first, {
			beat: openBeat,
			tension: 0.2,
			lowTension: true,
			deliveredEvent: null,
			resolvedPlotThisTurn: false,
		}, config);
		expect(build.phase).toBe("BUILD_UP");

		const peak = advancePacing(build, {
			beat: activeBeat,
			tension: 0.7,
			lowTension: false,
			deliveredEvent: null,
			resolvedPlotThisTurn: false,
		}, config);
		expect(peak.phase).toBe("PEAK");

		const release = advancePacing(peak, {
			beat: openBeat,
			tension: 0.4,
			lowTension: true,
			deliveredEvent: null,
			resolvedPlotThisTurn: false,
		}, config);
		expect(release.phase).toBe("RELEASE");

		const remainRelease = advancePacing(release, {
			beat: openBeat,
			tension: 0.3,
			lowTension: true,
			deliveredEvent: null,
			resolvedPlotThisTurn: false,
		}, config);
		const relaxation = advancePacing(remainRelease, {
			beat: openBeat,
			tension: 0.2,
			lowTension: true,
			deliveredEvent: null,
			resolvedPlotThisTurn: false,
		}, config);
		expect(relaxation.phase).toBe("RELAXATION");
	});

	it("keeps bounded history rings and records delivered events immutably", () => {
		const state = createInitialPacingState();
		const next = advancePacing(state, {
			beat: openBeat,
			tension: 0.2,
			lowTension: true,
			deliveredEvent: { id: "CACHE", category: "discovery", intensity: 1 },
			resolvedPlotThisTurn: false,
			location: "library",
			entities: ["A", "A"],
		}, createPacingConfig({ recentEventWindow: 1, entityMemoryTurns: 1 }));

		expect(next.storyTurn).toBe(1);
		expect(next.recentEvents).toEqual([
			{ id: "CACHE", category: "discovery", intensity: 1, storyTurn: 1 },
		]);
		expect(next.recentEntitySets).toEqual([["A"]]);
		expect(next.lastLocation).toBe("library");
		expect(state.storyTurn).toBe(0);
	});

	it("releases a stalled build-up and peaks after a high-intensity delivery", () => {
		const config = createPacingConfig({ stallEventsInBuildUp: 2 });
		const buildup = { ...createInitialPacingState(), phase: "BUILD_UP" as const };
		const firstDelivery = advancePacing(buildup, {
			beat: openBeat,
			tension: 0.2,
			lowTension: true,
			deliveredEvent: { id: "ONE", category: "omen", intensity: 1 },
			resolvedPlotThisTurn: false,
		}, config);
		expect(firstDelivery.phase).toBe("BUILD_UP");

		const stalled = advancePacing(firstDelivery, {
			beat: openBeat,
			tension: 0.2,
			lowTension: true,
			deliveredEvent: { id: "TWO", category: "social", intensity: 1 },
			resolvedPlotThisTurn: false,
		}, config);
		expect(stalled.phase).toBe("RELAXATION");

		const highIntensity = advancePacing(buildup, {
			beat: openBeat,
			tension: 0.2,
			lowTension: true,
			deliveredEvent: { id: "PEAK", category: "combat", intensity: 4 },
			resolvedPlotThisTurn: false,
		}, config);
		expect(highIntensity.phase).toBe("PEAK");
	});

	it("persists establishing-scene timing separately from player world state", () => {
		const next = advancePacing(createInitialPacingState(), {
			beat: {
				beat: "WORLDBUILDING",
				permission: "PROTECTED",
				reasons: ["The party entered a new location."],
				establishingScene: true,
				establishingBeat: "WORLDBUILDING",
			},
			tension: 0,
			lowTension: true,
			deliveredEvent: null,
			resolvedPlotThisTurn: false,
		}, createPacingConfig());

		expect(next.lastEstablishingStoryTurn).toBe(1);
		expect(next.lastEstablishingBeat).toBe("WORLDBUILDING");
	});
});
