// src/lib/narrative/director/prompt-router.ts
/** Stage 5 assumption: written narrative is storyteller-routed; selection choices are referee-routed. */

import {
	refereeResponseSchema,
	storytellerResponseSchema,
} from "@/lib/narrative/domain/schemas";
import {
	REFEREE_SYSTEM_PROMPT,
	STORYTELLER_SYSTEM_PROMPT,
} from "@/lib/narrative/domain/prompts";
import type { InputType } from "@/lib/narrative/domain/types";

/** One schema-bound prompt selected for a player input kind. */
export type RoutedPrompt =
	| { kind: "referee"; systemPrompt: string; schema: typeof refereeResponseSchema }
	| { kind: "storyteller"; systemPrompt: string; schema: typeof storytellerResponseSchema };

/** Selects the strict response contract for a player input type. */
export interface PromptRouter {
	/** @returns System instructions and the corresponding Zod response schema. */
	route(inputType: InputType): RoutedPrompt;
}

/** Default route mapping from input kind to model role. */
export class DefaultPromptRouter implements PromptRouter {
	/** @returns A referee route for choices, otherwise the storyteller route. */
	route(inputType: InputType): RoutedPrompt {
		if (inputType === "SELECTION_CHOICE") {
			return {
				kind: "referee",
				systemPrompt: REFEREE_SYSTEM_PROMPT,
				schema: refereeResponseSchema,
			};
		}
		return {
			kind: "storyteller",
			systemPrompt: STORYTELLER_SYSTEM_PROMPT,
			schema: storytellerResponseSchema,
		};
	}
}