"use server";

/** Authenticated equip/unequip server action for a character inventory. */
import { revalidatePath } from "next/cache";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { readItemStatModifiers } from "@/lib/engine/rules";
import { prisma } from "@/lib/prisma";

/**
 * Toggles equipment state for one owned weapon or armor item.
 * @param inventoryItemId Inventory instance to equip or unequip.
 * @returns Nothing after revalidating the gameplay session.
 * @sideEffects Updates inventory records and refreshes /session.
 * @throws Error for unauthenticated, unowned, or unequippable items.
 */
export async function toggleInventoryEquipment(inventoryItemId: string): Promise<void> {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    throw new Error("You must be signed in to manage equipment.");
  }

  const entry = await prisma.inventoryItem.findFirst({
    where: { id: inventoryItemId, character: { userId: session.user.id } },
    include: { item: true },
  });
  if (!entry) {
    throw new Error("Inventory item not found for this user.");
  }

  if (entry.isEquipped) {
    await prisma.inventoryItem.update({ where: { id: entry.id }, data: { isEquipped: false } });
    revalidatePath("/session");
    return;
  }

  const modifiers = readItemStatModifiers(entry.item.statModifiers);
  const itemType = entry.item.type.toUpperCase();
  const slot = entry.slot ?? (itemType === "WEAPON"
    ? "main_hand"
    : itemType === "ARMOR"
      ? modifiers.shieldBonus ? "off_hand" : "body"
      : null);
  if ((itemType !== "WEAPON" && itemType !== "ARMOR") || !slot) {
    throw new Error("Only weapons and armor can be equipped.");
  }

  await prisma.$transaction(async (transaction) => {
    await transaction.inventoryItem.updateMany({
      where: {
        characterId: entry.characterId,
        slot,
        isEquipped: true,
        id: { not: entry.id },
      },
      data: { isEquipped: false },
    });
    await transaction.inventoryItem.update({
      where: { id: entry.id },
      data: { isEquipped: true, slot },
    });
  });

  revalidatePath("/session");
}