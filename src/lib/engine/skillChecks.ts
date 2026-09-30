/** Parses the structured skill-check notation emitted in Dungeon Master text. */

export type SkillCheckResult = {
	id: string;
	ability: string;
	name: string;
	result: number;
	target: number;
	outcome: string;
};

const skillCheckPattern = /\(?\s*(STR|DEX|CON|INT|WIS|CHA|Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma)(?:\s*\/\s*([^:()[\]\r\n]+))?\s+Check\s*:\s*(\d+)\s*\/\s*(\d+)(?:\s*-\s*([^\)\]\r\n]+))?\s*[)\]]?/gi;

/**
 * Extracts narrated skill-check result/target pairs without rolling again.
 * @param text Dungeon Master transcript text.
 * @param sourceId Stable source-message identity for animation remounting.
 * @returns Checks in their order of appearance.
 */
export function parseSkillChecks(text: string, sourceId: string): SkillCheckResult[] {
	return [...text.matchAll(skillCheckPattern)].map((match, index) => ({
		id: `${sourceId}-check-${index}`,
		ability: match[1].toLocaleUpperCase(),
		name: match[2]?.trim() || "Ability check",
		result: Number(match[3]),
		target: Number(match[4]),
		outcome: match[5]?.trim() || "Resolved",
	}));
}