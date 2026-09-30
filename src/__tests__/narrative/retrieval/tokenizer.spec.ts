// src/__tests__/narrative/retrieval/tokenizer.spec.ts
import { describe, expect, it } from "vitest";
import { encode } from "gpt-tokenizer";
import {
	GptTokenizerCounter,
	HeuristicTokenCounter,
} from "@/lib/narrative/retrieval/tokenizer";

describe("narrative token counters", () => {
	it("uses the GPT tokenizer encoding length", () => {
		const counter = new GptTokenizerCounter();
		const text = "The party enters the old keep.";

		expect(counter.name).toContain("gpt-tokenizer");
		expect(counter.count(text)).toBe(encode(text).length);
	});

	it("estimates ASCII words, non-ASCII characters, and punctuation", () => {
		const counter = new HeuristicTokenCounter();

		expect(counter.name).toContain("NOT-A-HARD-LIMIT");
		expect(counter.count("ab 123!é")).toBeCloseTo(5 / 4 + 1 / 1.5 + 1);
	});
});