export type PlayerInputParts = {
	action: string;
	thought: string;
	dialogue: string;
};

const playerInputTranscriptPrefix = "[[PLAYER_INPUT_V1]]";

/** Validates and trims the explicitly classified player input fields. */
export function parsePlayerInputParts(value: unknown): PlayerInputParts | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	const input = value as Record<string, unknown>;
	const allowedKeys = new Set(["action", "thought", "dialogue"]);
	if (Object.keys(input).some((key) => !allowedKeys.has(key))
		|| typeof input.action !== "string"
		|| typeof input.thought !== "string"
		|| typeof input.dialogue !== "string") {
		return null;
	}
	return {
		action: input.action.trim(),
		thought: input.thought.trim(),
		dialogue: input.dialogue.trim(),
	};
}

/** Serializes typed input as an unambiguous, versioned transcript record. */
export function serializePlayerInputTranscript(input: PlayerInputParts): string {
	return `${playerInputTranscriptPrefix}${JSON.stringify(input)}`;
}

/** Upgrades legacy untyped player text to action-only context without guessing its intent. */
export function normalizePlayerInputTranscript(content: string): string {
	if (content.startsWith(playerInputTranscriptPrefix)) {
		try {
			if (parsePlayerInputParts(JSON.parse(content.slice(playerInputTranscriptPrefix.length)))) {
				return content;
			}
		} catch {
			return serializePlayerInputTranscript({ action: content, thought: "", dialogue: "" });
		}
	}
	return serializePlayerInputTranscript({ action: content, thought: "", dialogue: "" });
}

/** Builds a display-only rendering of the structured record for the session transcript. */
export function formatPlayerInputForDisplay(content: string): string {
	if (!content.startsWith(playerInputTranscriptPrefix)) {
		return content;
	}
	try {
		const input = parsePlayerInputParts(JSON.parse(content.slice(playerInputTranscriptPrefix.length)));
		if (!input || !input.action && !input.thought && !input.dialogue) {
			return content;
		}
		return [
			input.action ? `Action:\n${input.action}` : null,
			input.thought ? `Private thought (not spoken):\n${input.thought}` : null,
			input.dialogue ? `Spoken dialogue:\n${input.dialogue}` : null,
		].filter((section): section is string => section !== null).join("\n\n");
	} catch {
		return content;
	}
}

/** Returns only public action and spoken words for retrieval/event context. */
export function getPublicPlayerInput(input: PlayerInputParts): string {
	return [
		input.action ? `Action:\n${input.action}` : null,
		input.dialogue ? `Spoken dialogue:\n${input.dialogue}` : null,
	].filter((section): section is string => section !== null).join("\n\n");
}
