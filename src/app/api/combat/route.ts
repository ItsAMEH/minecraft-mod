/** Starts encounters and advances the server-owned initiative queue. */
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { rollInitiative, type EncounterState } from "@/lib/engine/rules";
import { prisma } from "@/lib/prisma";

type CombatRequest = {
	action?: unknown;
	campaignId?: unknown;
	monsters?: unknown;
};

type MonsterInput = { name: string; dexterity: number; hp: number; armorClass: number };

/**
 * Starts a party encounter or advances the current participant's turn.
 * @param request JSON containing campaignId, action, and optional monster definitions.
 * @returns Current encounter state and ordered participants.
 * @sideEffects Mutates campaign encounter state and participant rows.
 */
export async function POST(request: Request): Promise<NextResponse> {
	const session = await getServerSession(authOptions);
	if (!session?.user?.id) {
		return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
	}

	const body = (await request.json()) as CombatRequest;
	if (typeof body.campaignId !== "string" || typeof body.action !== "string") {
		return NextResponse.json({ error: "Campaign ID and combat action are required." }, { status: 400 });
	}

	const campaign = await prisma.campaign.findFirst({
		where: { id: body.campaignId, status: "active", characters: { some: { userId: session.user.id } } },
		include: { characters: true, encounterParticipants: { where: { isActive: true }, orderBy: { turnOrder: "asc" } } },
	});
	if (!campaign) {
		return NextResponse.json({ error: "You are not part of an active campaign." }, { status: 404 });
	}

	if (body.action === "start") {
		if (campaign.encounterState !== "OUT_OF_COMBAT") {
			return NextResponse.json({ error: "An encounter is already active." }, { status: 409 });
		}
		const rawMonsters = Array.isArray(body.monsters) ? body.monsters : [];
		const monsters: MonsterInput[] = rawMonsters.flatMap((value) => {
			if (typeof value !== "object" || value === null) return [];
			const monster = value as Record<string, unknown>;
			return typeof monster.name === "string" && Number.isInteger(monster.dexterity) && Number.isInteger(monster.hp) && Number.isInteger(monster.armorClass)
				? [{ name: monster.name.trim().slice(0, 80), dexterity: monster.dexterity as number, hp: monster.hp as number, armorClass: monster.armorClass as number }]
				: [];
		}).slice(0, 12);
		const initiative = rollInitiative([
			...campaign.characters.map((character) => ({ id: character.id, dexterity: character.dexterity, kind: "CHARACTER" as const })),
			...monsters.map((monster, index) => ({ id: `monster-${index}`, dexterity: monster.dexterity, kind: "MONSTER" as const })),
		]);
		const participantById = new Map(monsters.map((monster, index) => [`monster-${index}`, monster]));
		const updated = await prisma.$transaction(async (transaction) => {
			await transaction.encounterParticipant.deleteMany({ where: { campaignId: campaign.id } });
			await transaction.campaign.update({ where: { id: campaign.id }, data: { encounterState: "INITIATIVE_ROLLING", currentTurnIndex: 0, roundNumber: 1 } });
			for (const entry of initiative) {
				const monster = participantById.get(entry.id);
				const character = campaign.characters.find((candidate) => candidate.id === entry.id);
				await transaction.encounterParticipant.create({
					data: {
						campaignId: campaign.id,
						characterId: character?.id,
						name: character?.name ?? monster?.name ?? entry.id,
						kind: entry.kind,
						dexterity: entry.dexterity,
						initiative: entry.initiative,
						hp_current: character?.hp_current ?? monster?.hp,
						hp_max: character?.hp_max ?? monster?.hp,
						armor_class: character?.armor_class ?? monster?.armorClass,
						turnOrder: entry.turnOrder,
					},
				});
			}
			return transaction.campaign.update({ where: { id: campaign.id }, data: { encounterState: "IN_COMBAT" }, include: { encounterParticipants: { where: { isActive: true }, orderBy: { turnOrder: "asc" } } } });
		});
		return NextResponse.json({ encounterState: updated.encounterState as EncounterState, currentTurnIndex: updated.currentTurnIndex, roundNumber: updated.roundNumber, participants: updated.encounterParticipants });
	}

	if (body.action === "end-turn") {
		if (campaign.encounterState !== "IN_COMBAT" || campaign.encounterParticipants.length === 0) {
			return NextResponse.json({ error: "No active encounter turn exists." }, { status: 409 });
		}
		const current = campaign.encounterParticipants[campaign.currentTurnIndex] ?? campaign.encounterParticipants[0];
		if (current.kind === "CHARACTER" && current.characterId && !campaign.characters.some((character) => character.id === current.characterId && character.userId === session.user.id)) {
			return NextResponse.json({ error: "Only the active character can end this turn." }, { status: 409 });
		}
		const nextIndex = (campaign.currentTurnIndex + 1) % campaign.encounterParticipants.length;
		const updated = await prisma.campaign.update({ where: { id: campaign.id }, data: { currentTurnIndex: nextIndex, roundNumber: nextIndex === 0 ? { increment: 1 } : undefined }, include: { encounterParticipants: { where: { isActive: true }, orderBy: { turnOrder: "asc" } } } });
		return NextResponse.json({ encounterState: updated.encounterState as EncounterState, currentTurnIndex: updated.currentTurnIndex, roundNumber: updated.roundNumber, participants: updated.encounterParticipants });
	}

	return NextResponse.json({ error: "Unsupported combat action." }, { status: 400 });
}
