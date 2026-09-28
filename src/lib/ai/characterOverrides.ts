/** Extracts explicitly labeled premade character ability overrides from a campaign plot. */

export type CharacterStatOverrides = Partial<{
	strength: number;
	dexterity: number;
	constitution: number;
	intelligence: number;
	wisdom: number;
	charisma: number;
}>;

const statPatterns = {
	strength: /\b(?:STR|STRENGTH)\b\s*(?:(?:is|of|[:=\-])\s*)?(\d{1,3})(?:\s*\/\s*(?:20|100)|\s+out\s+of\s+(?:20|100))?/i,
	dexterity: /\b(?:DEX|DEXTERITY)\b\s*(?:(?:is|of|[:=\-])\s*)?(\d{1,3})(?:\s*\/\s*(?:20|100)|\s+out\s+of\s+(?:20|100))?/i,
	constitution: /\b(?:CON|CONSTITUTION|END|ENDURANCE)\b\s*(?:(?:is|of|[:=\-])\s*)?(\d{1,3})(?:\s*\/\s*(?:20|100)|\s+out\s+of\s+(?:20|100))?/i,
	intelligence: /\b(?:INT|INTELLIGENCE)\b\s*(?:(?:is|of|[:=\-])\s*)?(\d{1,3})(?:\s*\/\s*(?:20|100)|\s+out\s+of\s+(?:20|100))?/i,
	wisdom: /\b(?:WIS|WISDOM)\b\s*(?:(?:is|of|[:=\-])\s*)?(\d{1,3})(?:\s*\/\s*(?:20|100)|\s+out\s+of\s+(?:20|100))?/i,
	charisma: /\b(?:CHA|CHARISMA)\b\s*(?:(?:is|of|[:=\-])\s*)?(\d{1,3})(?:\s*\/\s*(?:20|100)|\s+out\s+of\s+(?:20|100))?/i,
} as const;

function normalizeScore(value: number): number {
	return Math.max(1, Math.min(20, value > 20 ? Math.round(value / 5) : value));
}

/**
 * Finds explicit ability labels in the plot near a character's name.
 * @param plot Player-authored context/story.
 * @param characterName Created character name.
 * @param characterCount Number of campaign characters.
 * @returns Created-character ability values to override, or null when none are explicit.
 */
export function extractCharacterStatOverrides(
	plot: string,
	characterName: string,
	characterCount: number,
): CharacterStatOverrides | null {
	const normalizedPlot = plot.trim();
	const nameIndex = normalizedPlot.toLocaleLowerCase().indexOf(characterName.trim().toLocaleLowerCase());
	if (nameIndex < 0 && characterCount > 1) {
		return null;
	}

	const source = nameIndex >= 0
		? normalizedPlot.slice(nameIndex, nameIndex + 3000)
		: normalizedPlot;
	const overrides: CharacterStatOverrides = {};
	for (const [field, pattern] of Object.entries(statPatterns) as Array<[keyof CharacterStatOverrides, RegExp]>) {
		const match = source.match(pattern);
		if (match) {
			overrides[field] = normalizeScore(Number(match[1]));
		}
	}
	return Object.keys(overrides).length > 0 ? overrides : null;
}
