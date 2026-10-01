// src/__tests__/ai/memoryRetrieval.test.ts
import { afterEach, describe, expect, it, vi } from "vitest";
import { retrieveRelevantFacts, retrieveRelevantHistory, type RetrievableFact, type RetrievableMessage } from "@/lib/ai/memoryRetrieval";
import { HashingEmbedder } from "@/lib/narrative/retrieval/vector-index";

afterEach(() => {
	vi.restoreAllMocks();
});

/** Builds a retrievable transcript row with a stable timestamp. */
function makeMessage(id: string, content: string, minutesAgo: number, speakerName?: string): RetrievableMessage {
	return { id, content, speakerName, timestamp: new Date(Date.now() - minutesAgo * 60_000) };
}

/** Builds a retrievable fact row with a stable creation time. */
function makeFact(id: string, what: string, minutesAgo: number, embedding: number[] | null = null): RetrievableFact {
	return {
		id,
		what,
		who: [],
		whenLabel: "earlier",
		whereLabel: "the keep",
		why: "plot reasons",
		createdAt: new Date(Date.now() - minutesAgo * 60_000),
		embedding,
	};
}

describe("retrieveRelevantHistory", () => {
	it("returns nothing when there are no candidates or the query is blank", async () => {
		expect(await retrieveRelevantHistory([], "find the key")).toEqual([]);
		expect(await retrieveRelevantHistory([makeMessage("A", "The iron key is under the mat.", 10)], "   ")).toEqual([]);
	});

	it("ranks the lexically relevant older message ahead of an unrelated one", async () => {
		const candidates = [
			makeMessage("KEY", "Captain Voss hid the iron gate key inside the old well.", 120),
			makeMessage("WEATHER", "The party discusses how cold the northern road has become.", 90),
		];

		const results = await retrieveRelevantHistory(candidates, "Where did Captain Voss hide the gate key?");

		expect(results[0]).toContain("iron gate key");
	});

	it("uses an injected embedder for semantic fusion without calling the network", async () => {
		const candidates = [
			makeMessage("PROMISE", "Elder Mira promised to reward the party once the bandits are gone.", 60, "Elder Mira"),
			makeMessage("UNRELATED", "A merchant haggles over the price of rope.", 45),
		];

		const results = await retrieveRelevantHistory(
			candidates,
			"What did Elder Mira promise us?",
			{ embedder: new HashingEmbedder(32) },
		);

		expect(results.some((entry) => entry.includes("Elder Mira promised"))).toBe(true);
		expect(results.some((entry) => entry.startsWith("NPC Elder Mira: "))).toBe(true);
	});

	it("falls back to lexical-only ranking when the embedder throws", async () => {
		const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const failingEmbedder = {
			dim: 8,
			embed: async (): Promise<Float32Array> => {
				throw new Error("provider unavailable");
			},
		};
		const candidates = [makeMessage("A", "The bridge collapsed after the storm.", 30)];

		const results = await retrieveRelevantHistory(candidates, "bridge storm", { embedder: failingEmbedder });

		expect(results).toEqual(["The bridge collapsed after the storm."]);
		expect(warning).toHaveBeenCalledWith(
			"Semantic history retrieval unavailable; falling back to lexical-only ranking.",
			expect.any(Error),
		);
	});
});

describe("retrieveRelevantFacts", () => {
	it("returns nothing when there are no facts or the query is blank", async () => {
		expect(await retrieveRelevantFacts([], "find the key")).toEqual([]);
		expect(await retrieveRelevantFacts([makeFact("A", "The key is hidden.", 10)], " ")).toEqual([]);
	});

	it("tags the top result with its fact ID for later resolution", async () => {
		const facts = [
			makeFact("KEY_FACT", "Captain Voss hid the iron gate key inside the old well.", 120),
			makeFact("WEATHER_FACT", "The northern road grew cold and icy.", 90),
		];

		const results = await retrieveRelevantFacts(facts, "Where did Captain Voss hide the gate key?");

		expect(results[0]).toContain("[[FACT:KEY_FACT]]");
		expect(results[0]).toContain("iron gate key");
	});

	it("reuses a persisted embedding instead of recomputing it", async () => {
		const embedder = new HashingEmbedder(16);
		const promiseEmbedding = Array.from(await embedder.embed("Elder Mira promised to reward the party."));
		const facts = [
			makeFact("PROMISE_FACT", "Elder Mira promised to reward the party.", 60, promiseEmbedding),
			makeFact("UNRELATED_FACT", "A merchant haggles over rope.", 45, null),
		];
		let embedCallCount = 0;
		const countingEmbedder = {
			dim: embedder.dim,
			embed: async (text: string) => {
				embedCallCount += 1;
				return embedder.embed(text);
			},
		};

		const results = await retrieveRelevantFacts(facts, "What did Elder Mira promise us?", { embedder: countingEmbedder });

		expect(results.some((entry) => entry.includes("Elder Mira promised"))).toBe(true);
		// Only the query is embedded; persisted fact embeddings are reused as-is.
		expect(embedCallCount).toBe(1);
	});

	it("falls back to lexical-only ranking when the embedder throws", async () => {
		const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const failingEmbedder = {
			dim: 8,
			embed: async (): Promise<Float32Array> => {
				throw new Error("provider unavailable");
			},
		};
		const facts = [makeFact("BRIDGE_FACT", "The bridge collapsed after the storm.", 30)];

		const results = await retrieveRelevantFacts(facts, "bridge storm", { embedder: failingEmbedder });

		expect(results).toEqual(["[[FACT:BRIDGE_FACT]] The bridge collapsed after the storm. Who: unspecified. When: earlier. Where: the keep. Why: plot reasons."]);
		expect(warning).toHaveBeenCalledWith(
			"Semantic fact retrieval unavailable; falling back to lexical-only ranking.",
			expect.any(Error),
		);
	});
});
