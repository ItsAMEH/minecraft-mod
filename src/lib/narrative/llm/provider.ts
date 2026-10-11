import 'server-only';
// src/lib/narrative/llm/provider.ts
/** Gemini structured generation uses provider JSON mode and the selected Zod response contract. */

import {
	ApiError,
	GoogleGenAI,
	type EmbedContentParameters,
	type EmbedContentResponse,
	type GenerateContentParameters,
	type GenerateContentResponse,
	type HttpRetryOptions,
} from "@google/genai";
import { z, type ZodType } from "zod";
import type { LlmClient } from "@/lib/narrative/llm/client";
import type { Embedder } from "@/lib/narrative/retrieval/vector-index";

/** JSON response mode required for every Gemini completion. */
export const GEMINI_JSON_RESPONSE_MIME_TYPE = "application/json";
/** Semantic embedding model used with the shared Google SDK client. */
export const GEMINI_EMBEDDING_MODEL = "gemini-embedding-001";
/** Safe default completion allowance, measured in tokens. */
export const GEMINI_DEFAULT_MAX_OUTPUT_TOKENS = 1200;
/** Bounded exponential retry with jitter; 429 is excluded to avoid retrying daily quota failures. */
export const GEMINI_HTTP_RETRY_OPTIONS: HttpRetryOptions = {
	attempts: 3,
	initialDelay: 0.5,
	maxDelay: 4,
	expBase: 2,
	jitter: 0.2,
	httpStatusCodes: [408, 500, 502, 503, 504],
};
/** Default semantic embedding dimension. */
const GEMINI_EMBEDDING_DEFAULT_DIMENSION = 128;
/** Daily-quota phrases that should not trigger a second model request. */
const DAILY_QUOTA_MARKERS = ["per_day", "per day", "daily quota", "daily limit"];

/** The SDK methods needed by generation and embedding; injectable to test without network access. */
export interface GeminiModelClient {
	generateContent(parameters: GenerateContentParameters): Promise<GenerateContentResponse>;
	embedContent(parameters: EmbedContentParameters): Promise<EmbedContentResponse>;
}

/** Server-side Gemini credentials and bounded model configuration. */
export interface GeminiProviderOptions {
	apiKey: string;
	model: string;
	fallbackModel: string;
	maxOutputTokens: number;
	modelClient?: GeminiModelClient;
}

let sharedApiKey: string | undefined;
let sharedGeminiClient: GeminiModelClient | undefined;

/** Returns one process-wide Google SDK client, rejecting credential changes without logging secrets. */
function getSharedGeminiClient(apiKey: string): GeminiModelClient {
	if (sharedGeminiClient && sharedApiKey !== apiKey) {
		throw new Error("Gemini client is already initialized with a different API key");
	}
	if (!sharedGeminiClient) {
		const sdk = new GoogleGenAI({
			apiKey,
			httpOptions: { retryOptions: GEMINI_HTTP_RETRY_OPTIONS },
		});
		sharedGeminiClient = {
			generateContent: (parameters) => sdk.models.generateContent(parameters),
			embedContent: (parameters) => sdk.models.embedContent(parameters),
		};
		sharedApiKey = apiKey;
	}
	return sharedGeminiClient;
}

/** Converts the selected Zod contract to Gemini's OpenAPI 3.0 response-schema format. */
function toGeminiResponseSchema(schema: ZodType): unknown {
	const generated = z.toJSONSchema(schema, { target: "openapi-3.0" });
	if (typeof generated !== "object" || generated === null || Array.isArray(generated)) {
		throw new TypeError("Zod response schema did not produce an OpenAPI object");
	}
	const responseSchema = { ...generated };
	delete responseSchema.$schema;
	return responseSchema;
}

/** Treats retryable Gemini errors as fallback candidates but avoids daily-quota retries. */
function isFallbackEligible(error: unknown): boolean {
	if (error instanceof ApiError) {
		if (error.status === 429) {
			const message = error.message.toLowerCase();
			return !DAILY_QUOTA_MARKERS.some((marker) => message.includes(marker));
		}
		return error.status === 503;
	}
	if (!(error instanceof Error)) {
		return false;
	}
	return error.name === "TimeoutError" || error.name === "AbortError" ||
		/timeout|timed out|fetch failed|network error/i.test(error.message) ||
		error.message === "Gemini returned no usable text";
}

/**
 * Creates a Gemini client with JSON mode, schema-constrained output, retries, and one fallback.
 * @param options Google key, primary/fallback model IDs, output token budget, and optional test client.
 * @returns Provider-independent completion interface.
 * @throws RangeError when the output token allowance is invalid.
 */
export function createLlmProvider(options: GeminiProviderOptions): LlmClient {
	if (!Number.isSafeInteger(options.maxOutputTokens) || options.maxOutputTokens < 1) {
		throw new RangeError("maxOutputTokens must be a positive safe integer");
	}
	const client = options.modelClient ?? getSharedGeminiClient(options.apiKey);
	const completeWithModel = async (
		model: string,
		system: string,
		user: string,
		responseSchema: ZodType,
	): Promise<string> => {
		const request: GenerateContentParameters = {
			model,
			contents: user,
			config: {
				systemInstruction: system,
				responseMimeType: GEMINI_JSON_RESPONSE_MIME_TYPE,
				responseSchema: toGeminiResponseSchema(responseSchema),
				maxOutputTokens: options.maxOutputTokens,
			},
		};
		const response = await client.generateContent(request);
		const text = response.text;
		if (typeof text !== "string" || text.trim().length === 0) {
			throw new Error("Gemini returned no usable text");
		}
		return text;
	};

	return {
		async complete(system: string, user: string, responseSchema: ZodType): Promise<string> {
			try {
				return await completeWithModel(options.model, system, user, responseSchema);
			} catch (error) {
				if (!isFallbackEligible(error) || options.fallbackModel === options.model) {
					throw error;
				}
				return completeWithModel(options.fallbackModel, system, user, responseSchema);
			}
		},
	};
}

/** Semantic Gemini embedder sharing the process-wide SDK client. */
export function createGeminiEmbedder(
	apiKey: string,
	dim = GEMINI_EMBEDDING_DEFAULT_DIMENSION,
): Embedder {
	if (!Number.isSafeInteger(dim) || dim < 1) {
		throw new RangeError("Embedding dimension must be a positive safe integer");
	}
	const client = getSharedGeminiClient(apiKey);
	return {
		dim,
		modelId: GEMINI_EMBEDDING_MODEL,
		async embed(text: string): Promise<Float32Array> {
			const response = await client.embedContent({
				model: GEMINI_EMBEDDING_MODEL,
				contents: text,
				config: { outputDimensionality: dim },
			});
			const values = response.embeddings?.[0]?.values;
			if (!values || values.length !== dim || values.some((value) => !Number.isFinite(value))) {
				throw new Error("Gemini returned an invalid embedding vector");
			}
			return Float32Array.from(values);
		},
	};
}