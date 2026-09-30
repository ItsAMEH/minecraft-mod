// src/lib/narrative/llm/client.ts
/** Stage 5 assumption: provider calls return the complete model response as text; parsing and retries belong to the director. */

import type { ZodType } from "zod";

/** Minimal provider-independent language-model interface. */
export interface LlmClient {
	/**
	 * Completes one request.
	 * @param system System instructions for the selected response schema.
	 * @param user User/context message.
	 * @returns Complete raw response text.
	 */
	complete(system: string, user: string, responseSchema: ZodType): Promise<string>;
}

/** Gemini provider implementation lives in llm/provider.ts and imports 'server-only'. */