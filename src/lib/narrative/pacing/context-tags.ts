import type { EncounterState } from "@/lib/engine/rules";

/** Structured transcript metadata used to build NarrativeContext scene tags. */
export interface ContextTagMessage {
	role: string;
	speakerName?: string | null;
}

/**
 * Derives scene tags from encounter state and structured transcript roles.
 * @param messages Persisted campaign transcript in chronological order.
 * @param encounterState Current combat state from the campaign.
 * @returns Tags consumed by NarrativeContext and beat inference.
 */
export function buildNarrativeContextTags(
	messages: readonly ContextTagMessage[],
	encounterState: EncounterState,
): string[] {
	if (encounterState === "IN_COMBAT") {
		return ["combat"];
	}

	let lastPlayerActionIndex = -1;
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		if (messages[index].role === "user" || messages[index].role === "system") {
			lastPlayerActionIndex = index;
			break;
		}
	}

	const hasNamedNpcDialogue = messages
		.slice(lastPlayerActionIndex + 1)
		.some((message) => message.role === "npc" && Boolean(message.speakerName?.trim()));
	return hasNamedNpcDialogue ? ["dialogue"] : [];
}
