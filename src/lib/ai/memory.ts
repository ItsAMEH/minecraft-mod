/** Extracts the compact continuity ledger returned alongside a DM response. */

const memoryBlockPattern = /```campaign-memory\s*([\s\S]*?)```/i;

/**
 * Removes and validates the campaign-memory JSON block.
 * @param response Complete Gemini response.
 * @returns Narrative without the block and an optional bounded memory summary.
 */
export function parseCampaignMemory(response: string): { narrative: string; summary: string | null } {
	const match = response.match(memoryBlockPattern);
	if (!match) {
		return { narrative: response.trim(), summary: null };
	}

	try {
		const payload: unknown = JSON.parse(match[1]);
		if (typeof payload === "object" && payload !== null && !Array.isArray(payload)) {
			const summary = (payload as { summary?: unknown }).summary;
			if (typeof summary === "string" && summary.trim().length > 0) {
				return { narrative: response.replace(match[0], "").trim(), summary: summary.trim().slice(0, 12000) };
			}
		}
	} catch {
		// Invalid model memory is ignored; the original transcript remains authoritative.
	}

	return { narrative: response.replace(match[0], "").trim(), summary: null };
}
