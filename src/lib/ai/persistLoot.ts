/** Applies validated loot awards to authorized campaign characters in a Prisma transaction. */
import { Prisma } from "@prisma/client";
import type { LootAward } from "@/lib/ai/loot";

export type LootRecipient = {
  id: string;
  name: string;
};

/**
 * Persists item and currency awards, assigning named rewards only to campaign members.
 * @param transaction Active Prisma transaction client shared with the triggering message.
 * @param recipients Characters eligible to receive campaign rewards.
 * @param awards Validated structured rewards extracted from Gemini output.
 * @param defaultRecipientId Optional recipient for awards with no characterName.
 * @returns Promise resolved after every eligible reward is stored.
 * @sideEffects Upserts catalog items, inventory instances, equipped slots, and currency balances.
 */
export async function persistLootAwards(
  transaction: Prisma.TransactionClient,
  recipients: LootRecipient[],
  awards: LootAward[],
  defaultRecipientId?: string,
): Promise<void> {
  const currencyByCharacter = new Map<string, { copper: number; silver: number; gold: number; platinum: number }>();
  const findRecipient = (characterName?: string) => {
    if (characterName) {
      return recipients.find((recipient) => recipient.name.toLocaleLowerCase() === characterName.toLocaleLowerCase());
    }
    return recipients.find((recipient) => recipient.id === defaultRecipientId);
  };

  for (const award of awards) {
    const recipient = findRecipient(award.characterName);
    if (!recipient) {
      continue;
    }

    if (award.kind === "currency") {
      const totals = currencyByCharacter.get(recipient.id) ?? { copper: 0, silver: 0, gold: 0, platinum: 0 };
      for (const denomination of Object.keys(award.amounts) as Array<keyof typeof totals>) {
        totals[denomination] += award.amounts[denomination] ?? 0;
      }
      currencyByCharacter.set(recipient.id, totals);
      continue;
    }

    const item = await transaction.item.upsert({
      where: { name: award.itemName },
      update: {},
      create: {
        name: award.itemName,
        type: award.type,
        baseValue: award.baseValue,
        statModifiers: award.statModifiers as Prisma.InputJsonValue,
      },
    });

    if (award.isEquipped && award.slot) {
      await transaction.inventoryItem.updateMany({
        where: { characterId: recipient.id, slot: award.slot, isEquipped: true },
        data: { isEquipped: false },
      });
    }

    const existing = await transaction.inventoryItem.findFirst({
      where: { characterId: recipient.id, itemId: item.id, slot: award.slot },
    });
    if (existing) {
      await transaction.inventoryItem.update({
        where: { id: existing.id },
        data: {
          quantity: { increment: award.quantity },
          ...(award.isEquipped ? { isEquipped: true } : {}),
        },
      });
    } else {
      await transaction.inventoryItem.create({
        data: {
          characterId: recipient.id,
          itemId: item.id,
          quantity: award.quantity,
          slot: award.slot,
          isEquipped: award.isEquipped,
        },
      });
    }
  }

  for (const [characterId, totals] of currencyByCharacter) {
    await transaction.currency.upsert({
      where: { characterId },
      create: { characterId, ...totals },
      update: {
        copper: { increment: totals.copper },
        silver: { increment: totals.silver },
        gold: { increment: totals.gold },
        platinum: { increment: totals.platinum },
      },
    });
  }
}