import 'server-only';
// src/lib/narrative/env.ts
/** Stage 5 assumption: Gemini is the provider; narrative settings default from the Campaign Gemini configuration when not overridden. */

import { z } from "zod";

/** Validated server-only narrative environment variables. */
export interface NarrativeEnv {
	DATABASE_URL: string;
	NARRATIVE_LLM_PROVIDER: "gemini";
	NARRATIVE_LLM_API_KEY: string;
	NARRATIVE_LLM_MODEL: string;
	NARRATIVE_LLM_FALLBACK_MODEL: string;
	NARRATIVE_MAX_CONTEXT_TOKENS: number;
	NARRATIVE_RESERVED_OUTPUT_TOKENS: number;
	NARRATIVE_TMIN_SECONDS: number;
	NARRATIVE_REFRACTORY_BASE_SECONDS: number;
	NARRATIVE_LAMBDA_BASE: number;
	NARRATIVE_LAMBDA_0: number;
}

/** Gemini 3.5 Flash Lite's documented input-token window. */
const GEMINI_MAX_INPUT_TOKENS = 1_048_576;
/** Gemini 3.x maximum output token count. */
const GEMINI_MAX_OUTPUT_TOKENS = 65_536;
/** Defaults shared with .env.example for NarrativeDirector-only configuration. */
const DEFAULT_NARRATIVE_ENVIRONMENT = {
	provider: "gemini",
	model: "gemini-3.5-flash-lite",
	fallbackModel: "gemini-3.1-flash-lite",
	maxContextTokens: "12000",
	reservedOutputTokens: "1200",
	tMinSeconds: "180",
	refractoryBaseSeconds: "60",
	lambdaBase: "0.003",
	lambda0: "0.002",
} as const;

const narrativeEnvSchema = z.object({
	DATABASE_URL: z.string().trim().min(1),
	NARRATIVE_LLM_PROVIDER: z.literal("gemini"),
	NARRATIVE_LLM_API_KEY: z.string().trim().min(1),
	NARRATIVE_LLM_MODEL: z.string().trim().min(1),
	NARRATIVE_LLM_FALLBACK_MODEL: z.string().trim().min(1),
	NARRATIVE_MAX_CONTEXT_TOKENS: z.coerce.number().int().positive().max(GEMINI_MAX_INPUT_TOKENS),
	NARRATIVE_RESERVED_OUTPUT_TOKENS: z.coerce.number().int().positive().max(GEMINI_MAX_OUTPUT_TOKENS),
	NARRATIVE_TMIN_SECONDS: z.coerce.number().positive(),
	NARRATIVE_REFRACTORY_BASE_SECONDS: z.coerce.number().positive(),
	NARRATIVE_LAMBDA_BASE: z.coerce.number().positive(),
	NARRATIVE_LAMBDA_0: z.coerce.number().positive(),
});

/**
 * Validates the required narrative environment and reports all invalid variables together.
 * @param source Process environment or a test source.
 * @returns Parsed server configuration.
 * @throws Error with every missing or invalid variable name and reason.
 */
export function loadNarrativeEnv(
	source: Record<string, string | undefined> = process.env,
): NarrativeEnv {
	const normalizedSource = {
		...source,
		NARRATIVE_LLM_PROVIDER:
			configuredValue(source.NARRATIVE_LLM_PROVIDER) ?? DEFAULT_NARRATIVE_ENVIRONMENT.provider,
		NARRATIVE_LLM_API_KEY:
			configuredValue(source.NARRATIVE_LLM_API_KEY) ?? configuredValue(source.GEMINI_API_KEY),
		NARRATIVE_LLM_MODEL:
			configuredValue(source.NARRATIVE_LLM_MODEL)
			?? configuredValue(source.GEMINI_MODEL)
			?? DEFAULT_NARRATIVE_ENVIRONMENT.model,
		NARRATIVE_LLM_FALLBACK_MODEL:
			configuredValue(source.NARRATIVE_LLM_FALLBACK_MODEL)
			?? configuredValue(source.GEMINI_FALLBACK_MODEL)
			?? DEFAULT_NARRATIVE_ENVIRONMENT.fallbackModel,
		NARRATIVE_MAX_CONTEXT_TOKENS:
			configuredValue(source.NARRATIVE_MAX_CONTEXT_TOKENS) ?? DEFAULT_NARRATIVE_ENVIRONMENT.maxContextTokens,
		NARRATIVE_RESERVED_OUTPUT_TOKENS:
			configuredValue(source.NARRATIVE_RESERVED_OUTPUT_TOKENS) ?? DEFAULT_NARRATIVE_ENVIRONMENT.reservedOutputTokens,
		NARRATIVE_TMIN_SECONDS:
			configuredValue(source.NARRATIVE_TMIN_SECONDS) ?? DEFAULT_NARRATIVE_ENVIRONMENT.tMinSeconds,
		NARRATIVE_REFRACTORY_BASE_SECONDS:
			configuredValue(source.NARRATIVE_REFRACTORY_BASE_SECONDS) ?? DEFAULT_NARRATIVE_ENVIRONMENT.refractoryBaseSeconds,
		NARRATIVE_LAMBDA_BASE:
			configuredValue(source.NARRATIVE_LAMBDA_BASE) ?? DEFAULT_NARRATIVE_ENVIRONMENT.lambdaBase,
		NARRATIVE_LAMBDA_0:
			configuredValue(source.NARRATIVE_LAMBDA_0) ?? DEFAULT_NARRATIVE_ENVIRONMENT.lambda0,
	};
	const result = narrativeEnvSchema.safeParse(normalizedSource);
	if (result.success) {
		return result.data;
	}

	const issuesByVariable = new Map<string, string[]>();
	for (const issue of result.error.issues) {
		const variable = String(issue.path[0] ?? "environment");
		const messages = issuesByVariable.get(variable) ?? [];
		messages.push(issue.message);
		issuesByVariable.set(variable, messages);
	}
	const details = [...issuesByVariable]
		.sort(([left], [right]) => compareIds(left, right))
		.map(([variable, messages]) => `- ${variable}: ${messages.join("; ")}`)
		.join("\n");
	throw new Error(`Invalid narrative server environment:\n${details}`);
}

/** Compares names by code unit for stable error output. */
function compareIds(a: string, b: string): number {
	if (a < b) {
		return -1;
	}
	if (a > b) {
		return 1;
	}
	return 0;
}

/** Returns the first non-empty environment value after trimming surrounding whitespace. */
function configuredValue(...values: Array<string | undefined>): string | undefined {
	return values.find((value) => typeof value === "string" && value.trim().length > 0)?.trim();
}