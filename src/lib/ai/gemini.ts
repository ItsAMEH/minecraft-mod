/** Shared Gemini text-generation helpers with quota-aware model fallback. */
import { GoogleGenAI, type GenerateContentParameters, type GenerateContentResponse } from "@google/genai";
import { isGeminiRateLimitError } from "@/lib/ai/providerErrors";

type GeminiTextRequest = Omit<GenerateContentParameters, "model">;

/**
 * Returns the primary and fallback text models, omitting duplicate configuration.
 * @returns Model IDs in preferred-attempt order.
 */
function getGeminiTextModels(): string[] {
	const primaryModel = process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite";
	const fallbackModel = process.env.GEMINI_FALLBACK_MODEL?.trim() || "gemini-3.1-flash-lite";
	return [...new Set([primaryModel, fallbackModel])];
}

/**
 * Generates one non-streamed response and switches models only for quota errors.
 * @param gemini Configured Gemini SDK client.
 * @param request Generation contents and options shared by both model attempts.
 * @returns The first successful model response.
 * @sideEffects Sends one or more requests to the Gemini API.
 */
export async function generateGeminiContentWithFallback(
	gemini: GoogleGenAI,
	request: GeminiTextRequest,
): Promise<GenerateContentResponse> {
	const models = getGeminiTextModels();
	for (const [index, model] of models.entries()) {
		try {
			return await gemini.models.generateContent({ ...request, model });
		} catch (error) {
			if (!isGeminiRateLimitError(error) || index === models.length - 1) {
				throw error;
			}
			console.warn("Gemini text quota exhausted; switching to fallback model.", {
				model,
				fallbackModel: models[index + 1],
			});
		}
	}
	throw new Error("Gemini text generation failed for all configured models.");
}

/**
 * Streams one response, switching models only for quota errors before any text is emitted.
 * @param gemini Configured Gemini SDK client.
 * @param request Generation contents and options shared by both model attempts.
 * @returns An async stream from the first successful model.
 * @sideEffects Sends one or more requests to the Gemini API.
 */
export async function* generateGeminiContentStreamWithFallback(
	gemini: GoogleGenAI,
	request: GeminiTextRequest,
): AsyncGenerator<GenerateContentResponse, void, unknown> {
	const models = getGeminiTextModels();
	for (const [index, model] of models.entries()) {
		let emittedText = false;
		try {
			const stream = await gemini.models.generateContentStream({ ...request, model });
			for await (const chunk of stream) {
				if (chunk.text) {
					emittedText = true;
				}
				yield chunk;
			}
			return;
		} catch (error) {
			// Once narrative has reached the client, restarting on another model would duplicate or contradict it.
			if (!isGeminiRateLimitError(error) || emittedText || index === models.length - 1) {
				throw error;
			}
			console.warn("Gemini text quota exhausted before stream output; switching to fallback model.", {
				model,
				fallbackModel: models[index + 1],
			});
		}
	}
	throw new Error("Gemini text generation failed for all configured models.");
}