import { afterEach, describe, expect, it, vi } from "vitest";
import type { GoogleGenAI, GenerateContentResponse } from "@google/genai";
import {
	generateGeminiContentStreamWithFallback,
	generateGeminiContentWithFallback,
} from "@/lib/ai/gemini";

function responseWithText(text: string): GenerateContentResponse {
	return { get text() { return text; } } as GenerateContentResponse;
}

describe("Gemini streaming fallback", () => {
	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("switches from Gemini 3.5 to 3.1 when the primary model is rate limited before output", async () => {
		vi.stubEnv("GEMINI_MODEL", "gemini-3.5-flash-lite");
		vi.stubEnv("GEMINI_FALLBACK_MODEL", "gemini-3.1-flash-lite");
		const requestedModels: string[] = [];
		const gemini = {
			models: {
				generateContentStream: vi.fn(async ({ model }: { model: string }) => {
					requestedModels.push(model);
					if (model === "gemini-3.5-flash-lite") {
						throw new Error("429 RESOURCE_EXHAUSTED");
					}
					return (async function* () {
						yield responseWithText("The tide turns.");
					})();
				}),
			},
		} as unknown as GoogleGenAI;
		const chunks: string[] = [];

		for await (const chunk of generateGeminiContentStreamWithFallback(gemini, { contents: "Continue the scene." })) {
			chunks.push(chunk.text ?? "");
		}

		expect(requestedModels).toEqual(["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
		expect(chunks.join("")).toBe("The tide turns.");
	});

	it("switches non-streaming generation to Gemini 3.1 when the primary is rate limited", async () => {
		vi.stubEnv("GEMINI_MODEL", "gemini-3.5-flash-lite");
		vi.stubEnv("GEMINI_FALLBACK_MODEL", "gemini-3.1-flash-lite");
		const requestedModels: string[] = [];
		const gemini = {
			models: {
				generateContent: vi.fn(async ({ model }: { model: string }) => {
					requestedModels.push(model);
					if (model === "gemini-3.5-flash-lite") {
						throw new Error("429 RESOURCE_EXHAUSTED");
					}
					return responseWithText("The party gathers.");
				}),
			},
		} as unknown as GoogleGenAI;

		const response = await generateGeminiContentWithFallback(gemini, { contents: "Open the campaign." });

		expect(requestedModels).toEqual(["gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]);
		expect(response.text).toBe("The party gathers.");
	});
});