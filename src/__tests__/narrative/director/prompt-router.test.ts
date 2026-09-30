// src/__tests__/narrative/director/prompt-router.test.ts
import { describe, expect, it } from "vitest";
import { DefaultPromptRouter } from "@/lib/narrative/director/prompt-router";

describe("DefaultPromptRouter", () => {
	it("routes choices to referee schema and written turns to storyteller schema", () => {
		const router = new DefaultPromptRouter();

		expect(router.route("SELECTION_CHOICE").kind).toBe("referee");
		expect(router.route("WRITTEN_NARRATIVE").kind).toBe("storyteller");
	});
});