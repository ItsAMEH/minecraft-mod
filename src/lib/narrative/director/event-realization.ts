import { z } from "zod";
import type { DynamicEvent } from "@/lib/narrative/events/registry";
import type { LlmClient } from "@/lib/narrative/llm/client";
import type { PacingPhase } from "@/lib/narrative/pacing/state";
import { completeWithSchemaRetry } from "@/lib/narrative/director/validated-completion";

/** Maximum model-generated event text retained for a single delivery. */
export const MAX_REALIZED_EVENT_TEXT_LENGTH = 600;

/** Strict event realization response contract. */
export const eventRealizationResponseSchema = z.object({
	eventText: z.string().trim().min(1).max(MAX_REALIZED_EVENT_TEXT_LENGTH),
}).strict();

/** Instructions for realizing an authored event seed as a short, in-scene continuation. */
export const EVENT_REALIZATION_SYSTEM_PROMPT = [
	"You are a narrative event writer continuing an existing scene.",
	"Write 1 to 3 sentences that continue the scene naturally and introduce the supplied development without resolving it.",
	"Do not add meta commentary, decide outcomes for the player's character, or contradict the supplied seed.",
	"End on an open hook and return only JSON matching the requested schema.",
].join(" ");

/** Context required to realize one selected event. */
export interface EventRealizationInput {
	narrativeText: string;
	event: DynamicEvent;
	location: string;
	entities: string[];
	phase: PacingPhase;
}

/** Generates bounded event prose, returning null so callers can safely use the raw seed on failure. */
export async function realizeEventText(
	llm: LlmClient,
	input: EventRealizationInput,
): Promise<string | null> {
	const userMessage = JSON.stringify({
		recentNarrative: input.narrativeText.slice(-600),
		category: input.event.category,
		baseIntensity: input.event.baseIntensity,
		seed: input.event.promptFragment,
		location: input.location,
		entities: input.entities,
		phase: input.phase,
	});
	const completion = await completeWithSchemaRetry(
		llm,
		EVENT_REALIZATION_SYSTEM_PROMPT,
		userMessage,
		eventRealizationResponseSchema,
	);
	return completion.success ? completion.data.eventText : null;
}
