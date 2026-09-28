/** Extracts and validates the Dungeon Master's structured loot payload. */

export type ItemType = "WEAPON" | "ARMOR" | "CONSUMABLE" | "MISC";
export type EquipmentSlot =
  | "main_hand"
  | "off_hand"
  | "body"
  | "head"
  | "feet"
  | "hands"
  | "accessory";

/** Equipment slots required for a complete new-character starter kit. */
export const starterEquipmentSlots: EquipmentSlot[] = [
  "main_hand",
  "off_hand",
  "body",
  "head",
  "hands",
  "feet",
  "accessory",
];

export type LootAward =
  | {
      kind: "item";
      characterName?: string;
      itemName: string;
      type: ItemType;
      quantity: number;
      slot: EquipmentSlot | null;
      isEquipped: boolean;
      baseValue: number;
      statModifiers: Record<string, string | number>;
    }
  | {
      kind: "currency";
      characterName?: string;
      amounts: Partial<Record<"copper" | "silver" | "gold" | "platinum", number>>;
    };

const lootBlockPattern = /```loot-json\s*([\s\S]*?)```/i;
const itemTypes = new Set<ItemType>(["WEAPON", "ARMOR", "CONSUMABLE", "MISC"]);
const equipmentSlots = new Set<EquipmentSlot>([
  "main_hand",
  "off_hand",
  "body",
  "head",
  "feet",
  "hands",
  "accessory",
]);
const abilityFields = [
  "strength",
  "dexterity",
  "constitution",
  "intelligence",
  "wisdom",
  "charisma",
] as const;
const currencyFields = ["copper", "silver", "gold", "platinum"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedInteger(value: unknown, minimum: number, maximum: number): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= minimum && value <= maximum
    ? value
    : null;
}

function parseStatModifiers(value: unknown): Record<string, string | number> {
  if (!isRecord(value)) {
    return {};
  }

  const modifiers: Record<string, string | number> = {};

  for (const field of abilityFields) {
    const bonus = boundedInteger(value[field], -10, 10);
    if (bonus !== null) {
      modifiers[field] = bonus;
    }
  }

  for (const field of ["armorClass", "maxDexBonus", "shieldBonus", "attackBonus"] as const) {
    const bonus = boundedInteger(value[field], field === "maxDexBonus" ? 0 : -10, 20);
    if (bonus !== null) {
      modifiers[field] = bonus;
    }
  }

  if (value.weaponAbility === "strength" || value.weaponAbility === "dexterity") {
    modifiers.weaponAbility = value.weaponAbility;
  }
  if (typeof value.damage === "string" && /^\d{1,2}d\d{1,3}(?:[+-]\d{1,2})?$/i.test(value.damage)) {
    modifiers.damage = value.damage;
  }
  if (typeof value.condition === "string" && value.condition.trim().length > 0) {
    modifiers.condition = value.condition.trim().slice(0, 40);
  }
  const durability = boundedInteger(value.durability, 0, 100);
  if (durability !== null) {
    modifiers.durability = durability;
  }

  return modifiers;
}

function parseAward(value: unknown): LootAward | null {
  if (!isRecord(value)) {
    return null;
  }

  if (typeof value.itemName === "string" && value.itemName.trim().length > 0) {
    const quantity = boundedInteger(value.quantity ?? 1, 1, 1000);
    const baseValue = boundedInteger(value.baseValue ?? 0, 0, 10_000_000);
    const itemType = typeof value.type === "string" ? value.type.toUpperCase() : "MISC";
    const type = itemTypes.has(itemType as ItemType) ? (itemType as ItemType) : "MISC";
    const slot = typeof value.slot === "string" && equipmentSlots.has(value.slot as EquipmentSlot)
      ? (value.slot as EquipmentSlot)
      : null;

    if (quantity === null || baseValue === null) {
      return null;
    }

    return {
      kind: "item",
      characterName: typeof value.characterName === "string" ? value.characterName.trim().slice(0, 100) : undefined,
      itemName: value.itemName.trim().slice(0, 100),
      type,
      quantity,
      slot,
      isEquipped: value.isEquipped === true,
      baseValue,
      statModifiers: parseStatModifiers(value.statModifiers),
    };
  }

  const amounts: Partial<Record<(typeof currencyFields)[number], number>> = {};
  for (const denomination of currencyFields) {
    const amount = boundedInteger(value[denomination], 1, 1_000_000);
    if (amount !== null) {
      amounts[denomination] = amount;
    }
  }

  return Object.keys(amounts).length > 0
    ? {
        kind: "currency",
        characterName: typeof value.characterName === "string" ? value.characterName.trim().slice(0, 100) : undefined,
        amounts,
      }
    : null;
}

/**
 * Removes one fenced loot-json block and returns its valid item/currency awards.
 * @param response Complete Gemini response.
 * @returns Narrative without the machine payload and validated awards.
 */
export function parseLootResponse(response: string): { narrative: string; awards: LootAward[] } {
  const match = response.match(lootBlockPattern);
  if (!match) {
    return { narrative: response.trim(), awards: [] };
  }

  let awards: LootAward[] = [];
  try {
    const payload: unknown = JSON.parse(match[1]);
    if (isRecord(payload) && Array.isArray(payload.loot_awarded)) {
      awards = payload.loot_awarded
        .slice(0, 20)
        .map(parseAward)
        .filter((award): award is LootAward => award !== null);
    }
  } catch {
    awards = [];
  }

  return { narrative: response.replace(match[0], "").trim(), awards };
}