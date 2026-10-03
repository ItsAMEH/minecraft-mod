/** Normalizes Gemini provider failures into stable, non-sensitive user messages. */

/**
 * Detects Gemini quota/rate-limit failures from SDK or API error values.
 * @param error Unknown Gemini SDK rejection.
 * @returns True when the provider reports an exhausted quota or rate limit.
 */
export function isGeminiRateLimitError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	return /RESOURCE_EXHAUSTED|\b429\b|quota exceeded|rate limit/i.test(message);
}

/**
 * Detects provider responses that will not succeed if the same request is retried.
 * @param error Unknown Gemini SDK rejection.
 * @returns True for invalid requests, credentials, permissions, or model names.
 */
export function isGeminiNonRetryableError(error: unknown): boolean {
	const message = error instanceof Error ? error.message : String(error);
	let status: unknown;
	let providerStatus: unknown;
	let providerCode: unknown;

	if (typeof error === "object" && error !== null) {
		const errorRecord = error as Record<string, unknown>;
		status = errorRecord.status;
		providerCode = errorRecord.code;
	}

	try {
		const parsed = JSON.parse(message) as { error?: { code?: unknown; status?: unknown } };
		status ??= parsed.error?.code;
		providerStatus ??= parsed.error?.status;
		providerCode ??= parsed.error?.code;
	} catch {
		// SDK errors may not encode their provider response as JSON.
	}

	const statusText = `${String(status ?? "")} ${String(providerStatus ?? "")} ${String(providerCode ?? "")} ${message}`;
	return /\b(?:400|401|403|404)\b|INVALID_ARGUMENT|UNAUTHENTICATED|PERMISSION_DENIED|NOT_FOUND/i.test(statusText);
}

/**
 * Returns a concise user-facing message and HTTP status for a Gemini failure.
 * @param error Unknown Gemini SDK rejection.
 * @returns Stable message/status pair; raw provider details remain server-side.
 */
export function classifyGeminiError(error: unknown): { message: string; status: number } {
	const rawMessage = error instanceof Error ? error.message : String(error);
	if (isGeminiRateLimitError(error)) {
		const model = rawMessage.match(/model:\s*([a-z0-9._-]+)/i)?.[1];
		const inputTokens = /input_token_count|InputTokensPerModelPerMinute/i.test(rawMessage);
		const quota = inputTokens
			? "Gemini's per-minute input-token quota"
			: "Gemini's request quota";
		return {
			message: `${quota} is temporarily exhausted${model ? ` for ${model}` : ""}. This is separate from the daily token total. Wait for the rate-limit window to reset before trying again.`,
			status: 429,
		};
	}
	if (isGeminiNonRetryableError(error)) {
		console.error("Gemini rejected a non-retryable request:", error);
		return {
			message: "The AI service rejected this request configuration. The campaign response was not saved; please try again later.",
			status: 502,
		};
	}
	console.error("Gemini provider request failed:", error);
	return { message: "The Dungeon Master is temporarily unavailable. Please try again shortly.", status: 502 };
}