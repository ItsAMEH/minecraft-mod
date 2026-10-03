import { describe, expect, it } from "vitest";
import { classifyGeminiError, isGeminiNonRetryableError, isGeminiRateLimitError } from "@/lib/ai/providerErrors";

describe("Gemini provider error classification", () => {
	it("treats invalid request errors as terminal instead of retryable outages", () => {
		const error = new Error('{"error":{"code":400,"message":"Request contains an invalid argument.","status":"INVALID_ARGUMENT"}}');

		expect(isGeminiNonRetryableError(error)).toBe(true);
		expect(isGeminiRateLimitError(error)).toBe(false);
		expect(classifyGeminiError(error)).toEqual({
			message: "The AI service rejected this request configuration. The campaign response was not saved; please try again later.",
			status: 502,
		});
	});

	it("keeps quota errors retryable", () => {
		const error = new Error("429 RESOURCE_EXHAUSTED");

		expect(isGeminiNonRetryableError(error)).toBe(false);
		expect(isGeminiRateLimitError(error)).toBe(true);
	});
});
