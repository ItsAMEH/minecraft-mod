import type { ZodType } from "zod";
import type { LlmClient } from "@/lib/narrative/llm/client";

const RETRY_INSTRUCTION =
	"Your previous response did not match the required JSON schema. Return corrected RAW JSON ONLY.";
const JSON_FENCE_PATTERN = /^```(?:json)?\s*([\s\S]*?)\s*```$/i;

export type ValidatedCompletion<T> =
	| { success: true; data: T }
	| { success: false; raw: string; reason: string };

/** Completes and validates JSON, retrying one schema or parse failure exactly once. */
export async function completeWithSchemaRetry<T>(
	llm: LlmClient,
	systemPrompt: string,
	userMessage: string,
	schema: ZodType<T>,
	maxAttempts = 2,
): Promise<ValidatedCompletion<T>> {
	let raw = "";
	let failureReason = "Model returned no response";
	for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
		try {
			const attemptPrompt = attempt === 0
				? systemPrompt
				: `${systemPrompt}\n\n${RETRY_INSTRUCTION}`;
			raw = await llm.complete(attemptPrompt, userMessage, schema);
		} catch (error) {
			return {
				success: false,
				raw,
				reason: `Model request failed: ${error instanceof Error ? error.message : "Unknown provider error"}`,
			};
		}
		let decoded: unknown;
		try {
			const match = JSON_FENCE_PATTERN.exec(raw.trim());
			decoded = JSON.parse(match ? match[1] : raw);
		} catch {
			failureReason = "Model response was not valid JSON";
			continue;
		}
		const parsed = schema.safeParse(decoded);
		if (parsed.success) {
			return { success: true, data: parsed.data };
		}
		const reasons = parsed.error.issues.map((issue) => {
			const path = issue.path.map(String).join(".");
			return path ? `${path}: ${issue.message}` : issue.message;
		});
		failureReason = `Model response did not match its schema: ${reasons.join("; ")}`;
	}
	return { success: false, raw, reason: failureReason };
}
