"use server";

/** Server Actions for campaign creation, membership, and lifecycle management. */
import { randomInt } from "node:crypto";
import { Prisma } from "@prisma/client";
import { redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const inviteCodeCharacters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/**
 * Generates a six-character invite code using a cryptographically secure index.
 * @returns Uppercase alphanumeric campaign invite code.
 */
export async function generateInviteCode(): Promise<string> {
  return Array.from({ length: 6 }, () =>
    inviteCodeCharacters[randomInt(inviteCodeCharacters.length)],
  ).join("");
}

/**
 * Creates a campaign and atomically assigns the selected/latest host character.
 * @param name Campaign display name.
 * @param setting World-setting description.
 * @param genre Campaign genre.
 * @param plot Optional player-supplied plot premise.
 * @param characterId Optional explicitly selected unassigned host character.
 * @returns Never returns because successful creation redirects to the waiting room.
 * @sideEffects Creates Campaign and may update Character.campaign_id.
 */
export async function createCampaign(
  name: string,
  setting: string,
  genre: string,
  plot: string,
  characterId?: string,
): Promise<never> {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    throw new Error("You must be signed in to create a campaign.");
  }

  const trimmedName = name.trim();
  const trimmedSetting = setting.trim();
  const trimmedGenre = genre.trim();
  const trimmedPlot = plot.trim();

  if (trimmedName.length === 0) {
    throw new Error("Campaign name is required.");
  }

  let inviteCode = await generateInviteCode();
  let campaign;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      // Keep campaign creation and host assignment atomic so the waiting room
      // can never open with a campaign that only half-completed its setup.
      campaign = await prisma.$transaction(async (transaction) => {
        const hostCharacter = await transaction.character.findFirst({
          where: {
            ...(characterId ? { id: characterId } : {}),
            userId: session.user.id,
            campaign_id: null,
          },
          orderBy: { created_at: "desc" },
        });

        if (characterId && !hostCharacter) {
          throw new Error("The selected character is not available.");
        }

        const newCampaign = await transaction.campaign.create({
          data: {
            name: trimmedName,
            current_setting: trimmedSetting || null,
            genre: trimmedGenre || null,
            plot: trimmedPlot || null,
            inviteCode,
            host: {
              connect: { id: session.user.id },
            },
          },
        });

        if (hostCharacter) {
          await transaction.character.update({
            where: { id: hostCharacter.id },
            data: {
              campaign: {
                connect: { id: newCampaign.id },
              },
            },
          });
        }

        return newCampaign;
      }, {
        maxWait: 10_000,
        timeout: 20_000,
      });
      break;
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== "P2002" ||
        attempt === 4
      ) {
        throw error;
      }

      inviteCode = await generateInviteCode();
    }
  }

  if (!campaign) {
    throw new Error("Unable to generate a unique invite code.");
  }

  redirect(`/waiting-room?id=${encodeURIComponent(campaign.id)}`);
}

/**
 * Converts lobby form fields into the typed campaign creation action.
 * @param formData Submitted campaign form.
 * @returns Never returns because createCampaign redirects on success.
 * @sideEffects Delegates to createCampaign, which writes campaign state.
 */
export async function createCampaignFromForm(formData: FormData): Promise<never> {
  const name = formData.get("name");
  const setting = formData.get("setting");
  const genre = formData.get("genre");
  const plot = formData.get("plot");
  const characterId = formData.get("characterId");

  if (
    typeof name !== "string" ||
    typeof setting !== "string" ||
    typeof genre !== "string" ||
    typeof plot !== "string"
  ) {
    throw new Error("Campaign name, world setting, and genre are required.");
  }

  return createCampaign(
    name,
    setting,
    genre,
    plot,
    typeof characterId === "string" ? characterId : undefined,
  );
}

/**
 * Soft-closes an active campaign owned by the current user.
 * @param campaignId Campaign to close.
 * @returns Never returns because successful closure redirects to the lobby.
 * @sideEffects Marks the campaign closed and unassigns its characters.
 */
export async function closeCampaign(campaignId: string): Promise<never> {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    throw new Error("You must be signed in to close a campaign.");
  }

  const campaign = await prisma.campaign.findFirst({
    where: {
      id: campaignId,
      hostId: session.user.id,
      status: "active",
    },
  });

  if (!campaign) {
    throw new Error("Only the campaign host can close this active campaign.");
  }

  await prisma.$transaction([
    prisma.campaign.update({
      where: { id: campaign.id },
      data: { status: "closed" },
    }),
    prisma.character.updateMany({
      where: { campaign_id: campaign.id },
      data: { campaign_id: null },
    }),
  ]);

  redirect("/lobby");
}

/**
 * Removes the current user's character from an active campaign.
 * @param campaignId Campaign to leave.
 * @returns Never returns because successful departure redirects to the lobby.
 * @sideEffects Clears the user's Character.campaign_id relation.
 */
export async function leaveCampaign(campaignId: string): Promise<never> {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    throw new Error("You must be signed in to leave a campaign.");
  }

  const character = await prisma.character.findFirst({
    where: {
      campaign_id: campaignId,
      userId: session.user.id,
    },
  });

  if (!character) {
    throw new Error("You are not a member of this campaign.");
  }

  await prisma.character.update({
    where: { id: character.id },
    data: { campaign_id: null },
  });

  redirect("/lobby");
}

/**
 * Validates an invite code and routes valid users to the campaign lobby.
 * @param code User-entered six-character invite code.
 * @returns Error object for invalid/full campaigns; valid codes redirect.
 * @sideEffects Reads campaign membership and may trigger a redirect.
 */
export async function verifyInviteCode(
  code: string,
): Promise<{ error?: string }> {
  const normalizedCode = code.trim().toUpperCase();

  if (!/^[A-Z0-9]{6}$/.test(normalizedCode)) {
    return { error: "Enter a valid 6-character invite code." };
  }

  const campaign = await prisma.campaign.findUnique({
    where: { inviteCode: normalizedCode },
    include: { characters: true },
  });

  if (!campaign) {
    return { error: "Invalid invite code." };
  }

  if (campaign.characters.length >= 6) {
    return { error: "Lobby is full." };
  }

  redirect(`/lobby?code=${encodeURIComponent(normalizedCode)}`);
}

/**
 * Assigns one owned unassigned character to a campaign after capacity checks.
 * @param campaignId Campaign to join.
 * @param characterId Character selected by the authenticated user.
 * @returns Never returns because successful membership redirects to the waiting room.
 * @sideEffects Updates Character.campaign_id.
 */
export async function joinCampaign(
  campaignId: string,
  characterId: string,
): Promise<never> {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    throw new Error("You must be signed in to join a campaign.");
  }

  const campaign = await prisma.campaign.findUnique({
    where: { id: campaignId },
    include: { characters: true },
  });

  if (!campaign) {
    throw new Error("Campaign not found.");
  }

  if (campaign.characters.length >= 6) {
    throw new Error("This campaign has reached the maximum capacity of 6 players.");
  }

  const character = await prisma.character.findFirst({
    where: {
      id: characterId,
      userId: session.user.id,
    },
  });

  if (!character) {
    throw new Error("Character not found for this user.");
  }

  if (character.campaign_id) {
    throw new Error("This character is already assigned to a campaign.");
  }

  await prisma.character.update({
    where: { id: character.id },
    data: {
      campaign: {
        connect: { id: campaignId },
      },
    },
  });

  redirect(`/waiting-room?id=${encodeURIComponent(campaignId)}`);
}
