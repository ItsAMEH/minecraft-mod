// src/__tests__/narrative/env.test.ts
import { describe, expect, it } from "vitest";
import { loadNarrativeEnv } from "@/lib/narrative/env";

const validEnvironment = {
	DATABASE_URL: "file:./dev.db",
	NARRATIVE_LLM_PROVIDER: "gemini",
	NARRATIVE_LLM_API_KEY: "test-key",
	NARRATIVE_LLM_MODEL: "gemini-3.5-flash-lite",
	NARRATIVE_LLM_FALLBACK_MODEL: "gemini-3.1-flash-lite",
	NARRATIVE_MAX_CONTEXT_TOKENS: "12000",
	NARRATIVE_RESERVED_OUTPUT_TOKENS: "1200",
	NARRATIVE_TMIN_SECONDS: "180",
	NARRATIVE_REFRACTORY_BASE_SECONDS: "60",
	NARRATIVE_LAMBDA_BASE: "0.003",
	NARRATIVE_LAMBDA_0: "0.002",
};

describe("loadNarrativeEnv", () => {
	it("coerces numeric settings and parses the provider", () => {
		const parsed = loadNarrativeEnv(validEnvironment);

		expect(parsed.NARRATIVE_MAX_CONTEXT_TOKENS).toBe(12000);
		expect(parsed.NARRATIVE_LLM_PROVIDER).toBe("gemini");
	});

	it("reports every missing or invalid setting together", () => {
		try {
			loadNarrativeEnv({});
			throw new Error("Expected environment validation to fail");
		} catch (error) {
			expect(error).toBeInstanceOf(Error);
			const message = error instanceof Error ? error.message : "";
			expect(message).toContain("DATABASE_URL");
			expect(message).toContain("NARRATIVE_LLM_PROVIDER");
			expect(message).toContain("NARRATIVE_LAMBDA_0");
		}
	});
});