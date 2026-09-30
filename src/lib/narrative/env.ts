import 'server-only';
// src/lib/narrative/env.ts
/** Stage 5 assumption: provider is selected explicitly and all token/time/rate inputs are positive finite values. */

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
	const result = narrativeEnvSchema.safeParse(source);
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