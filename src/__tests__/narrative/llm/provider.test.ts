// src/__tests__/narrative/llm/provider.test.ts
import { describe, expect, it } from "vitest";
import { ApiError, type EmbedContentParameters, type EmbedContentResponse, type GenerateContentParameters, type GenerateContentResponse } from "@google/genai";
import { refereeResponseSchema } from "@/lib/narrative/domain/schemas";
import {
	createLlmProvider,
	GEMINI_HTTP_RETRY_OPTIONS,
	GEMINI_JSON_RESPONSE_MIME_TYPE,
	type GeminiModelClient,
} from "@/lib/narrative/llm/provider";

/** Builds a typed text response without invoking the Google API. */
function responseWithText(text: string): GenerateContentResponse {
	return { get text() { return text; } } as GenerateContentResponse;
}

/** Creates a deterministic fake SDK client and records every generation request. */
function fakeClient(
	steps: Array<GenerateContentResponse | Error>,
	requests: GenerateContentParameters[],
): GeminiModelClient {
	return {
		async generateContent(parameters) {
			requests.push(parameters);
			const step = steps.shift();
			if (step instanceof Error) {
				throw step;
			}
			return step ?? responseWithText("");
		},
		async embedContent(_parameters: EmbedContentParameters): Promise<EmbedContentResponse> {
			return { embeddings: [] } as EmbedContentResponse;
		},
	};
}

/** Creates a Gemini provider with stable model IDs and a fake SDK transport. */
function createProvider(
	steps: Array<GenerateContentResponse | Error>,
	requests: GenerateContentParameters[],
) {
	return createLlmProvider({
		apiKey: "test-key",
		model: "gemini-3.5-flash-lite",
		fallbackModel: "gemini-3.1-flash-lite",
		maxOutputTokens: 1200,
		modelClient: fakeClient(steps, requests),
	});
}

describe("Gemini provider", () => {
	it("sets JSON mode, OpenAPI schema, system instruction, model, and output budget", async () => {
		const requests: GenerateContentParameters[] = [];
		const client = createProvider([responseWithText("{}")], requests);
		await client.complete("system instructions", "user context", refereeResponseSchema);
		const request = requests[0];
		const responseSchema = request.config?.responseSchema as Record<string, unknown>;
		const schemaProperties = responseSchema.properties as Record<string, unknown>;

		expect(request.model).toBe("gemini-3.5-flash-lite");
		expect(request.config?.responseMimeType).toBe(GEMINI_JSON_RESPONSE_MIME_TYPE);
		expect(request.config?.systemInstruction).toBe("system instructions");
		expect(request.config?.maxOutputTokens).toBe(1200);
		expect(responseSchema.type).toBe("object");
		expect(schemaProperties.actionValid).toMatchObject({ type: "boolean" });
		expect(schemaProperties.statChanges).toMatchObject({ type: "object" });
	});

	it("falls back to Gemini 3.1 after a retryable primary 503 with the same request", async () => {
		const requests: GenerateContentParameters[] = [];
		const client = createProvider([
			new ApiError({ status: 503, message: "overloaded" }),
			responseWithText("{}"),
		], requests);
		await client.complete("system", "user", refereeResponseSchema);

		expect(requests.map((request) => request.model)).toEqual([
			"gemini-3.5-flash-lite",
			"gemini-3.1-flash-lite",
		]);
		expect(requests[0].contents).toBe(requests[1].contents);
		expect(requests[0].config?.systemInstruction).toBe(requests[1].config?.systemInstruction);
		expect(requests[0].config?.responseMimeType).toBe(requests[1].config?.responseMimeType);
		expect(requests[0].config?.responseSchema).toEqual(requests[1].config?.responseSchema);
	});

	it("falls back once for a transient 429 but does not retry a daily-quota 429", async () => {
		const transientRequests: GenerateContentParameters[] = [];
		const transientClient = createProvider([
			new ApiError({ status: 429, message: "rate limit exceeded" }),
			responseWithText("{}"),
		], transientRequests);
		await transientClient.complete("system", "user", refereeResponseSchema);
		expect(transientRequests).toHaveLength(2);

		const dailyRequests: GenerateContentParameters[] = [];
		const dailyClient = createProvider([
			new ApiError({ status: 429, message: "daily quota limit reached" }),
			responseWithText("should not be requested"),
		], dailyRequests);
		await expect(dailyClient.complete("system", "user", refereeResponseSchema)).rejects.toBeInstanceOf(ApiError);
		expect(dailyRequests).toHaveLength(1);
	});

	it("does not fall back on permanent 400 or 401 errors", async () => {
		for (const status of [400, 401]) {
			const requests: GenerateContentParameters[] = [];
			const client = createProvider([
				new ApiError({ status, message: "permanent request error" }),
				responseWithText("should not be requested"),
			], requests);
			await expect(client.complete("system", "user", refereeResponseSchema)).rejects.toBeInstanceOf(ApiError);
			expect(requests).toHaveLength(1);
		}
	});

	it("falls back on empty or blocked model output", async () => {
		const requests: GenerateContentParameters[] = [];
		const client = createProvider([
			responseWithText("  "),
			responseWithText("{}"),
		], requests);
		expect(await client.complete("system", "user", refereeResponseSchema)).toBe("{}");
		expect(requests.map((request) => request.model)).toEqual([
			"gemini-3.5-flash-lite",
			"gemini-3.1-flash-lite",
		]);
	});

	it("configures finite exponential SDK retry with jitter and excludes 429", () => {
		expect(GEMINI_HTTP_RETRY_OPTIONS.attempts).toBe(3);
		expect(GEMINI_HTTP_RETRY_OPTIONS.expBase).toBe(2);
		expect(GEMINI_HTTP_RETRY_OPTIONS.jitter).toBeGreaterThan(0);
		expect(GEMINI_HTTP_RETRY_OPTIONS.httpStatusCodes).toContain(503);
		expect(GEMINI_HTTP_RETRY_OPTIONS.httpStatusCodes).not.toContain(429);
	});
});