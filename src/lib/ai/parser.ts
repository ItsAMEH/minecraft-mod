/** Parses the structured Character Status footer required by the Dungeon Master prompt. */

export type ParsedCharacterStatusFooter = {
	state: string;
	str: number;
	dex: number;
	end: number;
	tal: number;
	inventory: string;
};

const inventoryHeaderPattern = /^\s*(?:[-*]\s*)?(?:\*\*)?(?:Inventory|Currency)(?:\*\*)?\s*:/i;
const inventoryItemLinePattern = /^\s*(?:[-*]\s*)?.+?\s+x\d+\b.*(?:\((?:equipped|stowed)\)|\[(?:condition|durability)\s*:|\b(?:condition|durability)\s*:).*$/i;
const standaloneCurrencyLinePattern = /^\s*(?:[-*]\s*)?\d+\s*(?:cp|sp|gp|pp|copper|silver|gold|platinum)\b.*$/i;

/**
 * Removes model-emitted inventory listings from player-facing transcript text.
 * @param responseText Model or persisted transcript text.
 * @returns Text with standalone inventory, currency, and item-state lines removed.
 */
export function stripInventoryLines(responseText: string): string {
	return responseText
		.split(/\r?\n/u)
		.filter((line) =>
			!inventoryHeaderPattern.test(line) &&
			!inventoryItemLinePattern.test(line) &&
			!standaloneCurrencyLinePattern.test(line),
		)
		.join("\n")
		.replace(/\n{3,}/gu, "\n\n")
		.trim();
}

/**
 * Extracts State, STR, DEX, END, TAL, and Inventory from a Gemini response footer.
 * @param responseText Complete Gemini response, including its required status footer.
 * @returns Parsed values, or null when the footer is absent, incomplete, or invalid.
 */
export function parseCharacterStatusFooter(
	responseText: string,
): ParsedCharacterStatusFooter | null {
	// Capture group 1 is the delimited footer body, including its Character Status heading.
	const markedFooter = responseText.match(
		/---\s*\r?\n([\s\S]*?\*\*Character Status\*\*[\s\S]*?)\r?\n---(?:\s*\r?\n|\s*$)/i,
	);
	const statusHeaderIndex = responseText.search(/\*\*Character Status\*\*/i);
	const footerText = markedFooter?.[1]
		?? (statusHeaderIndex >= 0 ? responseText.slice(statusHeaderIndex) : "");

	if (!footerText) {
		return null;
	}

	// Capture group 1 is the full State value up to the end of its line.
	const stateMatch = footerText.match(/^\s*(?:[-*]\s*)?(?:\*\*)?State(?:\*\*)?\s*:\s*(.+?)\s*$/im);
	// Capture group 1 is the numeric value; an optional /100 suffix is accepted but not returned.
	const statPattern = (label: "STR" | "DEX" | "END" | "TAL") =>
		new RegExp(`^\\s*(?:[-*]\\s*)?(?:\\*\\*)?${label}(?:\\*\\*)?\\s*:\\s*(\\d{1,3})(?:\\s*\\/\\s*100)?\\s*$`, "im");
	const strMatch = footerText.match(statPattern("STR"));
	const dexMatch = footerText.match(statPattern("DEX"));
	const endMatch = footerText.match(statPattern("END"));
	const talMatch = footerText.match(statPattern("TAL"));
	// Capture group 1 holds the complete inventory line, including item conditions and durability notes.
	const inventoryMatch = footerText.match(/^\s*(?:[-*]\s*)?(?:\*\*)?Inventory(?:\*\*)?\s*:\s*(.*?)\s*$/im);

	if (!stateMatch || !strMatch || !dexMatch || !endMatch || !talMatch || !inventoryMatch) {
		return null;
	}

	const [str, dex, end, tal] = [strMatch, dexMatch, endMatch, talMatch].map((match) => Number(match[1]));
	if ([str, dex, end, tal].some((value) => !Number.isInteger(value) || value < 1 || value > 100)) {
		return null;
	}

	return {
		state: stateMatch[1].trim(),
		str,
		dex,
		end,
		tal,
		inventory: inventoryMatch[1].trim(),
	};
}

/**
 * Removes the delimited Character Status footer before storing/displaying narrative prose.
 * @param responseText Full Gemini response.
 * @returns Narrative without a recognized Character Status footer.
 */
export function stripCharacterStatusFooter(responseText: string): string {
	return responseText
		.replace(/(?:^|\r?\n)---\s*\r?\n[\s\S]*?\*\*Character Status\*\*[\s\S]*?\r?\n---(?=\r?\n|$)\s*/i, "\n")
		.replace(/(?:^|\r?\n)\s*(?:---\s*)?(?:\*\*)?Character Status(?:\*\*)?\s+(?:State\s*:)[\s\S]*?\r?\n\s*Inventory\s*:\s*[^\r\n]*(?:\r?\n|$)(?:\s*Currency\s*:\s*[^\r\n]*(?:\r?\n|$))?/i, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

/**
 * Removes condition metadata that Gemini sometimes appends to player-facing prose.
 * @param responseText Narrative text that may contain an inline Condition field.
 * @returns Narrative without the condition metadata block.
 */
export function stripConditionMetadata(responseText: string): string {
	return responseText
		.replace(/\s+Condition\s*:\s*[\s\S]*?(?=\r?\n\s*\r?\n|$)/gi, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}