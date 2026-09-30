// src/__tests__/narrative/llm/client.test.ts
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { LlmClient } from "@/lib/narrative/llm/client";

describe("LlmClient contract", () => {
	it("supports a provider-independent completion implementation", async () => {
		const fakeClient: LlmClient = {
			async complete(system, user, _responseSchema) {
				return `${system}:${user}`;
			},
		};

		expect(await fakeClient.complete("system", "user", z.string())).toBe("system:user");
	});
});