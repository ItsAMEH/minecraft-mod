/** Deterministic tabletop RPG calculations shared by actions and the character sheet. */

export type AbilityName =
	| "strength"
	| "dexterity"
	| "constitution"
	| "intelligence"
	| "wisdom"
	| "charisma";

export type EncounterState = "OUT_OF_COMBAT" | "INITIATIVE_ROLLING" | "IN_COMBAT";

export type InitiativeParticipant = {
	id: string;
	dexterity: number;
	kind: "CHARACTER" | "MONSTER";
	};

export type InitiativeResult = InitiativeParticipant & {
	roll: number;
	initiative: number;
	turnOrder: number;
};

export type ItemStatModifiers = Partial<Record<AbilityName, number>> & {
	armorClass?: number;
	maxDexBonus?: number;
	shieldBonus?: number;
	attackBonus?: number;
	weaponAbility?: "strength" | "dexterity";
	damage?: string;
	condition?: string;
	durability?: number;
};

export type EquippedItem = {
	isEquipped: boolean;
	slot: string | null;
	item: {
		type: string;
		statModifiers: unknown;
	};
};

/**
 * Converts an item's durability into a bounded attack penalty.
 * @param durability Current durability from 0 through 100.
 * @returns A zero-to-three penalty; values at or above 75 remain reliable.
 */
export function calculateDurabilityPenalty(durability: number | undefined): number {
	if (durability === undefined || durability >= 75) {
		return 0;
	}
	if (durability >= 50) {
		return 1;
	}
	if (durability >= 25) {
		return 2;
	}
	return 3;
}

const abilityNames: AbilityName[] = [
	"strength",
	"dexterity",
	"constitution",
	"intelligence",
	"wisdom",
	"charisma",
];

/**
 * Reads recognized, finite modifiers from a catalog item's JSON field.
 * @param value Untrusted JSON value from Prisma.
 * @returns Supported numeric bonuses and weapon properties.
 */
export function readItemStatModifiers(value: unknown): ItemStatModifiers {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return {};
	}

	const source = value as Record<string, unknown>;
	const modifiers: ItemStatModifiers = {};

	for (const ability of abilityNames) {
		const bonus = source[ability];
		if (typeof bonus === "number" && Number.isFinite(bonus)) {
			modifiers[ability] = bonus;
		}
	}

	for (const field of ["armorClass", "maxDexBonus", "shieldBonus", "attackBonus"] as const) {
		const bonus = source[field];
		if (typeof bonus === "number" && Number.isFinite(bonus)) {
			modifiers[field] = bonus;
		}
	}

	if (source.weaponAbility === "strength" || source.weaponAbility === "dexterity") {
		modifiers.weaponAbility = source.weaponAbility;
	}

	if (typeof source.damage === "string") {
		modifiers.damage = source.damage;
	}
	if (typeof source.condition === "string") {
		modifiers.condition = source.condition;
	}
	if (typeof source.durability === "number" && Number.isFinite(source.durability)) {
		modifiers.durability = source.durability;
	}

	return modifiers;
}

/**
 * Calculates the standard D&D 5e ability modifier.
 * @param score Ability score.
 * @returns Floor((score - 10) / 2).
 * @throws RangeError when score is not finite.
 */
export function calculateModifier(score: number): number {
	if (!Number.isFinite(score)) {
		throw new RangeError("Ability score must be a finite number.");
	}

	return Math.floor((score - 10) / 2);
}

/**
 * Rolls one or more dice and adds a flat modifier.
 * @param sides Number of die faces.
 * @param count Number of dice to roll.
 * @param modifier Flat amount added to the sum.
 * @returns Total, individual rolls, and modifier.
 * @throws RangeError for invalid dice parameters.
 */
export function rollDice(
	sides: number,
	count: number = 1,
	modifier: number = 0,
): { total: number; rolls: number[]; modifier: number } {
	if (!Number.isInteger(sides) || sides < 1) {
		throw new RangeError("Dice sides must be a positive integer.");
	}
	if (!Number.isInteger(count) || count < 0) {
		throw new RangeError("Dice count must be a non-negative integer.");
	}
	if (!Number.isFinite(modifier)) {
		throw new RangeError("Dice modifier must be finite.");
	}

	const rolls = Array.from({ length: count }, () => Math.floor(Math.random() * sides) + 1);
	return { total: rolls.reduce((sum, roll) => sum + roll, modifier), rolls, modifier };
}

/**
 * Rolls a d20, resolving advantage and disadvantage using the higher or lower die.
 * @param advantage Whether to keep the higher of two rolls.
 * @param disadvantage Whether to keep the lower of two rolls.
 * @returns Selected d20 result and underlying rolls.
 */
export function rollD20(
	advantage: boolean = false,
	disadvantage: boolean = false,
): { total: number; roll1: number; roll2?: number } {
	const roll1 = rollDice(20).total;
	if (advantage === disadvantage) {
		return { total: roll1, roll1 };
	}

	const roll2 = rollDice(20).total;
	return {
		total: advantage ? Math.max(roll1, roll2) : Math.min(roll1, roll2),
		roll1,
		roll2,
	};
}

/** Rolls and deterministically orders an encounter's initiative queue. */
export function rollInitiative(participants: InitiativeParticipant[]): InitiativeResult[] {
	return participants
		.map((participant) => {
			const roll = rollD20().total;
			return { ...participant, roll, initiative: roll + calculateModifier(participant.dexterity), turnOrder: 0 };
		})
		.sort((left, right) => right.initiative - left.initiative || right.dexterity - left.dexterity || left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id))
		.map((participant, turnOrder) => ({ ...participant, turnOrder }));
}

/**
 * Adds equipped bonuses to a base ability score.
 * @param baseScore Persisted character ability score.
 * @param inventory All owned inventory instances.
 * @param ability Ability receiving modifiers.
 * @returns Effective score after bonuses from equipped items.
 */
export function calculateEffectiveAbilityScore(
	baseScore: number,
	inventory: EquippedItem[],
	ability: AbilityName,
): number {
	return inventory.reduce((score, entry) => {
		if (!entry.isEquipped) {
			return score;
		}
		return score + (readItemStatModifiers(entry.item.statModifiers)[ability] ?? 0);
	}, baseScore);
}

/**
 * Calculates AC from equipped armor, its Dexterity cap, and shield bonuses.
 * @param baseArmorClass Character's unarmored/base AC.
 * @param dexterityScore Base Dexterity score.
 * @param inventory Character inventory entries.
 * @returns Calculated Armor Class.
 */
export function calculateArmorClass(
	baseArmorClass: number,
	dexterityScore: number,
	inventory: EquippedItem[],
): number {
	const armors = inventory
		.filter((entry) => entry.isEquipped && entry.item.type.toUpperCase() === "ARMOR")
		.map((entry) => readItemStatModifiers(entry.item.statModifiers));
	const bodyArmor = armors
		.filter((modifiers) => (modifiers.shieldBonus ?? 0) <= 0)
		.sort((left, right) => (right.armorClass ?? 0) - (left.armorClass ?? 0))[0];
	const shieldBonus = Math.max(0, ...armors.map((modifiers) => modifiers.shieldBonus ?? 0));
	const dexterityModifier = calculateModifier(
		calculateEffectiveAbilityScore(dexterityScore, inventory, "dexterity"),
	);
	const dexterityCap = bodyArmor?.maxDexBonus;
	const appliedDexterity = dexterityCap === undefined
		? dexterityModifier
		: Math.min(dexterityModifier, dexterityCap);

	return (bodyArmor?.armorClass ?? baseArmorClass) + appliedDexterity + shieldBonus;
}

/**
 * Calculates the standard level-based proficiency bonus.
 * @param level Character level; values below one use level one.
 * @returns Proficiency bonus, increasing at levels 5, 9, 13, and 17.
 */
export function calculateProficiencyBonus(level: number): number {
	return 2 + Math.floor((Math.max(1, Math.floor(level)) - 1) / 4);
}

/**
 * Calculates a weapon attack total from a d20, ability, proficiency, and item bonus.
 * @param d20Roll Raw die result.
 * @param abilityScore Effective STR or DEX score.
 * @param level Character level.
 * @param weaponModifiers Optional equipped weapon modifiers.
 * @returns Attack total and its modifier breakdown.
 */
export function calculateWeaponAttack(
	d20Roll: number,
	abilityScore: number,
	level: number,
	weaponModifiers: ItemStatModifiers = {},
): {
	total: number;
	abilityModifier: number;
	proficiencyBonus: number;
	itemBonus: number;
} {
	if (![d20Roll, abilityScore, level].every(Number.isFinite)) {
		throw new RangeError("Weapon attack values must be finite numbers.");
	}

	const abilityModifier = calculateModifier(abilityScore);
	const proficiencyBonus = calculateProficiencyBonus(level);
	const itemBonus = weaponModifiers.attackBonus ?? 0;
	const durabilityPenalty = calculateDurabilityPenalty(weaponModifiers.durability);

	return {
		total: d20Roll + abilityModifier + proficiencyBonus + itemBonus - durabilityPenalty,
		abilityModifier,
		proficiencyBonus,
		itemBonus: itemBonus - durabilityPenalty,
	};
}

/**
 * Determines whether a check meets its target number.
 * @param d20Roll Raw d20 result.
 * @param modifier Ability or proficiency modifier.
 * @param targetDC Difficulty class or target AC.
 * @returns True when the total meets or exceeds the target.
 */
export function resolveAction(d20Roll: number, modifier: number, targetDC: number): boolean {
	if (![d20Roll, modifier, targetDC].every(Number.isFinite)) {
		throw new RangeError("Action values must be finite numbers.");
	}
	return d20Roll + modifier >= targetDC;
}
