import { describe, expect, it } from "vitest";
import { createPacingConfig, DEFAULT_PACING_CONFIG } from "@/lib/narrative/pacing/config";
import { inferBeat, type BeatSignals } from "@/lib/narrative/pacing/beat";

function signals(overrides: Partial<BeatSignals> = {}): BeatSignals {
	return {
		tags: [],
		location: "hall",
		entities: [],
		timePhase: "night",
		inputType: "WRITTEN_NARRATIVE",
		newFacts: [],
		resolvedFacts: [],
		unknownResolvedFactIds: [],
		previous: {
			location: null,
			recentBeats: [],
			recentEntitySets: [],
			lastProtectedTick: null,
			storyTurn: 1,
		},
		tracker: { tension: 0, lowTension: true },
		signalsAvailable: true,
		...overrides,
	};
}

const openConfig = createPacingConfig({
	openTagBeats: { travel: "TRAVEL", exploration: "EXPLORATION", rest: "DOWNTIME" },
	dialogueTags: new Set(["dialogue"]),
});

describe("inferBeat", () => {
	it("uses a low-priority fact and an explicitly mapped travel tag as open travel", () => {
		const result = inferBeat(signals({
			tags: [" TRAVEL ", "travel"],
			newFacts: [{ id: "LOW", priorityWeight: 10 }],
		}), openConfig);

		expect(result).toMatchObject({ beat: "TRAVEL", permission: "OPEN" });
	});

	it("protects a high-priority new fact as a plot point", () => {
		const result = inferBeat(signals({
			newFacts: [{ id: "PLOT", priorityWeight: 70 }],
		}), DEFAULT_PACING_CONFIG);

		expect(result).toMatchObject({ beat: "PLOT_POINT", permission: "PROTECTED" });
	});

	it("protects turns that establish three or more facts as exposition", () => {
		const result = inferBeat(signals({
			newFacts: [
				{ id: "A", priorityWeight: 1 },
				{ id: "B", priorityWeight: 2 },
				{ id: "C", priorityWeight: 3 },
			],
		}), DEFAULT_PACING_CONFIG);

		expect(result).toMatchObject({ beat: "EXPOSITION", permission: "PROTECTED" });
	});

	it("protects resolved plot facts and carries their afterglow into the next turn", () => {
		const result = inferBeat(signals({
			resolvedFacts: [{ id: "RESOLVED", priorityWeight: 80 }],
		}), DEFAULT_PACING_CONFIG);
		const afterglow = inferBeat(signals({
			previous: {
				location: "hall",
				recentBeats: ["PLOT_POINT"],
				recentEntitySets: [],
				lastProtectedTick: 1,
				storyTurn: 2,
			},
		}), DEFAULT_PACING_CONFIG);

		expect(result.beat).toBe("PLOT_POINT");
		expect(afterglow).toMatchObject({ beat: "PLOT_POINT", permission: "PROTECTED" });
		expect(afterglow.reasons).toContain("The party is still in the reaction window after a plot beat.");
	});

	it("protects the first turn after a location change", () => {
		const result = inferBeat(signals({
			location: "market",
			previous: {
				location: "hall",
				recentBeats: [],
				recentEntitySets: [],
				lastProtectedTick: null,
				storyTurn: 4,
			},
		}), DEFAULT_PACING_CONFIG);

		expect(result).toMatchObject({ beat: "WORLDBUILDING", permission: "PROTECTED" });
	});

	it("honors configurable establishing duration without extending it indefinitely", () => {
		const config = createPacingConfig({
			establishingTurns: 2,
			openTagBeats: { travel: "TRAVEL" },
		});
		const establishing = inferBeat(signals({
			tags: ["travel"],
			location: "market",
			previous: {
				location: "road",
				recentBeats: [],
				recentEntitySets: [],
				lastProtectedTick: null,
				storyTurn: 5,
			},
		}), config);
		expect(establishing).toMatchObject({
			beat: "WORLDBUILDING",
			permission: "PROTECTED",
			establishingScene: true,
		});

		const afterLocationChange = (storyTurn: number) => inferBeat(signals({
			tags: ["travel"],
			location: "market",
			previous: {
				location: "market",
				recentBeats: ["WORLDBUILDING"],
				recentEntitySets: [],
				lastProtectedTick: null,
				storyTurn,
				lastEstablishingStoryTurn: 6,
				lastEstablishingBeat: "WORLDBUILDING",
			},
		}), config);
		expect(afterLocationChange(7).permission).toBe("PROTECTED");
		expect(afterLocationChange(8).permission).toBe("OPEN");
	});

	it("lets dialogue protection win over an open-scene signal", () => {
		const result = inferBeat(signals({ tags: ["dialogue", "travel"] }), openConfig);

		expect(result).toMatchObject({ beat: "DIALOGUE", permission: "PROTECTED" });
		expect(result.reasons).toContain("An open-scene tag also matched, but protected evidence takes precedence.");
	});

	it("classifies calm turns as open exploration when no protected or active rule matches", () => {
		expect(inferBeat(signals(), DEFAULT_PACING_CONFIG)).toMatchObject({
			beat: "EXPLORATION",
			permission: "OPEN",
		});
	});

	it("marks high tension as active", () => {
		const result = inferBeat(signals({ tracker: { tension: 0.8, lowTension: false } }), DEFAULT_PACING_CONFIG);

		expect(result).toMatchObject({ beat: "ACTION", permission: "ACTIVE" });
	});

	it("keeps turns without signals and tags restricted and records unknown resolved IDs", () => {
		const result = inferBeat(signals({
			unknownResolvedFactIds: ["UNKNOWN_ID"],
			signalsAvailable: false,
		}), DEFAULT_PACING_CONFIG);

		expect(result).toMatchObject({ beat: "UNKNOWN", permission: "RESTRICTED" });
		expect(result.reasons[0]).toContain("Unknown resolved fact IDs were ignored");
	});

	it("treats unavailable signals with supplied unrecognized tags as open exploration", () => {
		expect(inferBeat(signals({
			tags: ["unmapped"],
			signalsAvailable: false,
		}), DEFAULT_PACING_CONFIG)).toMatchObject({
			beat: "EXPLORATION",
			permission: "OPEN",
		});
	});

	it("protects an unseen entity for its establishing turn", () => {
		const result = inferBeat(signals({
			entities: ["New character"],
			previous: {
				location: "hall",
				recentBeats: [],
				recentEntitySets: [["Old character"]],
				lastProtectedTick: null,
				storyTurn: 4,
			},
		}), DEFAULT_PACING_CONFIG);

		expect(result).toMatchObject({ beat: "EXPOSITION", permission: "PROTECTED" });
	});
});
