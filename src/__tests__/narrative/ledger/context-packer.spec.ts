// src/__tests__/narrative/ledger/context-packer.spec.ts
import { describe, expect, it } from "vitest";
import {
	ContextBudgetExceededError,
	type LedgerEntry,
	type PinnedFact,
	type TurnPayload,
} from "@/lib/narrative/domain/types";
import { packContext } from "@/lib/narrative/ledger/context-packer";
import type { RetrievedDoc } from "@/lib/narrative/retrieval/query";
import { GptTokenizerCounter, type TokenCounter } from "@/lib/narrative/retrieval/tokenizer";

/** Deterministic word counter keeps budget tests easy to reason about. */
const wordCounter: TokenCounter = {
	name: "test-word-counter",
	count: (text) => text.split(/\s+/u).filter(Boolean).length,
};

/** Builds a fact fixture with a configurable priority and permanence. */
function makeFact(
	id: string,
	priorityWeight: number,
	permanent: boolean,
	what = id,
): PinnedFact {
	return {
		id,
		what,
		who: [],
		when: "now",
		where: "here",
		why: "test",
		priorityWeight,
		permanent,
		createdTick: 1,
	};
}

/** Creates empty optional context collections for concise packer tests. */
function packArgs(overrides: {
	coreFacts?: PinnedFact[];
	candidates?: RetrievedDoc[];
	history?: LedgerEntry[];
	buffer?: TurnPayload[];
	maxTokenEstimate?: number;
	reservedOutputTokens?: number;
	systemPromptTokens?: number;
	counter?: TokenCounter;
} = {}) {
	return {
		coreFacts: overrides.coreFacts ?? [],
		candidates: overrides.candidates ?? [],
		history: overrides.history ?? [],
		buffer: overrides.buffer ?? [],
		maxTokenEstimate: overrides.maxTokenEstimate ?? 100,
		reservedOutputTokens: overrides.reservedOutputTokens ?? 0,
		systemPromptTokens: overrides.systemPromptTokens ?? 0,
		counter: overrides.counter ?? wordCounter,
	};
}

describe("packContext", () => {
	it("assembles all sections in order and keeps active payload content verbatim", () => {
		const history: LedgerEntry = {
			timestampTick: 2,
			summary: "The party arrived",
			involvedEntities: ["Ari"],
			sourceFactIds: ["ARRIVAL"],
			confidence: 0.9,
		};
		const buffer: TurnPayload[] = [
			{ role: "director", content: "The gate creaks.", tick: 2, tokenEstimate: 4 },
			{ role: "player", content: "I open it.\nCarefully.", tick: 3, tokenEstimate: 4 },
		];
		const packed = packContext(
			packArgs({
				coreFacts: [makeFact("CORE", 100, true)],
				candidates: [{ id: "DOC", kind: "LORE", text: "Evidence text.", baseWeight: 70, tick: 2 }],
				history: [history],
				buffer,
			}),
		);
		const sectionOrder = [
			"[SYSTEM]",
			"[CORE FACTS]",
			"[RETRIEVED EVIDENCE]",
			"[LEDGER MILESTONES]",
			"[ACTIVE BUFFER]",
			"[CURRENT INPUT]",
		];

		expect(sectionOrder.map((section) => packed.text.indexOf(section))).toEqual(
			[...sectionOrder.map((section) => packed.text.indexOf(section))].sort((a, b) => a - b),
		);
		expect(packed.text).toContain("I open it.\nCarefully.");
		expect(packed.includedIds).toEqual(["CORE", "DOC"]);
	});

	it("drops lowest-priority non-permanent core facts and records dropped IDs", () => {
		const packed = packContext(
			packArgs({
				coreFacts: [
					makeFact("LOW", 1, false, "low priority fact"),
					makeFact("HIGH", 100, false, "high priority fact"),
				],
				maxTokenEstimate: 28,
			}),
		);

		expect(packed.mandatoryOverflow).toBe(true);
		expect(packed.droppedIds).toContain("LOW");
		expect(packed.includedIds).not.toContain("LOW");
		expect(packed.includedIds).toContain("HIGH");
	});

	it("throws when permanent core facts exceed the available budget", () => {
		expect(() =>
			packContext(
				packArgs({
					coreFacts: [makeFact("PERMANENT", 100, true, "this permanent fact cannot fit")],
					maxTokenEstimate: 5,
				}),
			),
		).toThrow(ContextBudgetExceededError);
	});

	it("skips overflowing candidates without truncation and tracks their IDs", () => {
		const packed = packContext(
			packArgs({
				candidates: [
					{ id: "FIT", kind: "LORE", text: "short evidence", baseWeight: 70, tick: 2 },
					{ id: "TOO_LONG", kind: "LORE", text: "this evidence document is much too long", baseWeight: 60, tick: 1 },
				],
				maxTokenEstimate: 16,
			}),
		);

		expect(packed.includedIds).toContain("FIT");
		expect(packed.droppedIds).toEqual(["TOO_LONG"]);
		expect(packed.text).not.toContain("this evidence document");
	});

	it("never exceeds the hard maximum over deterministic pseudo-random inputs", () => {
		const counter = new GptTokenizerCounter();
		let seed = 73_021;
		const nextRandom = (): number => {
			seed = (seed * 48_271) % 2_147_483_647;
			return seed / 2_147_483_647;
		};
		const alphabet = "abcdefghijklmnopqrstuvwxyz ,.!?";
		const makeText = (maximumLength: number): string => {
			const length = Math.floor(nextRandom() * maximumLength);
			let text = "";
			for (let index = 0; index < length; index += 1) {
				text += alphabet[Math.floor(nextRandom() * alphabet.length)];
			}
			return text;
		};

		for (let caseIndex = 0; caseIndex < 40; caseIndex += 1) {
			const candidates = Array.from({ length: 8 }, (_, index) => ({
				id: `DOC_${caseIndex}_${index}`,
				kind: "LORE" as const,
				text: makeText(160),
				baseWeight: 100 - index,
				tick: caseIndex,
			}));
			const packed = packContext(
				packArgs({
					coreFacts: [makeFact(`CORE_${caseIndex}`, 100, true, "The core holds.")],
					candidates,
					buffer: [
						{ role: "player", content: makeText(24), tick: caseIndex, tokenEstimate: 0 },
					],
					maxTokenEstimate: 256,
					reservedOutputTokens: 24,
					systemPromptTokens: 24,
					counter,
				}),
			);

			expect(counter.count(packed.text)).toBeLessThanOrEqual(256);
			expect(packed.estimatedTokens).toBeLessThanOrEqual(232);
		}
	});
});