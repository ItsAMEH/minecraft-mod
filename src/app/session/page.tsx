/** Server loader for one authenticated campaign gameplay session. */
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { normalizeStoredTranscriptMessages, selectRecentPlayerConversation } from "@/lib/ai/transcript";
import SessionClient from "./SessionClient";

type SessionPageProps = {
	searchParams: Promise<{ campaignId?: string }>;
};

/**
 * Loads the selected campaign, current player's character, inventory, and transcript.
 * @param searchParams Query parameters containing campaignId.
 * @returns Gameplay client or a character-required guard screen.
 * @sideEffects Reads the authenticated session and Prisma campaign records.
 */
export default async function SessionPage({ searchParams }: SessionPageProps) {
	const session = await getServerSession(authOptions);
	if (!session?.user?.id) {
		redirect("/api/auth/signin");
	}

	const { campaignId } = await searchParams;
	if (!campaignId) {
		redirect("/lobby");
	}

	const campaign = await prisma.campaign.findFirst({
		where: {
			id: campaignId,
			status: "active",
			OR: [
				{ hostId: session.user.id },
				{ characters: { some: { userId: session.user.id } } },
			],
		},
		include: {
			characters: {
				where: { userId: session.user.id },
				take: 1,
				include: {
					inventoryItems: {
						include: { item: true },
						orderBy: { item: { name: "asc" } },
					},
					currency: true,
				},
			},
			messages: { orderBy: [{ timestamp: "asc" }, { id: "asc" }] },
			encounterParticipants: { where: { isActive: true }, orderBy: { turnOrder: "asc" } },
		},
	});
	const character = campaign?.characters[0];

	if (!campaign || !character) {
		return (
			<main className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-100">
				<section className="max-w-lg rounded-2xl border border-amber-300/30 bg-slate-900 p-8 text-center">
					<p className="text-xs font-semibold uppercase tracking-[0.3em] text-amber-300">Character required</p>
					<h1 className="mt-3 text-2xl font-semibold text-white">Session unavailable</h1>
					<p className="mt-4 text-sm leading-6 text-slate-400">
						Assign one of your characters to this campaign before starting the session.
					</p>
				</section>
			</main>
		);
	}

	return (
		<SessionClient
			campaign={{
				campaignId: campaign.id,
				name: campaign.name,
				current_setting: campaign.current_setting,
				genre: campaign.genre,
				plot: campaign.plot,
				encounterState: campaign.encounterState,
				currentTurnIndex: campaign.currentTurnIndex,
				roundNumber: campaign.roundNumber,
				participants: campaign.encounterParticipants.map((participant) => ({ id: participant.id, characterId: participant.characterId, name: participant.name, kind: participant.kind, initiative: participant.initiative })),
			}}
			username={session.user.name ?? "Adventurer"}
			character={{
				...character,
				inventoryItems: character.inventoryItems.map((entry) => ({
					...entry,
					item: { ...entry.item, statModifiers: entry.item.statModifiers as unknown },
				})),
			}}
			messages={normalizeStoredTranscriptMessages(
				selectRecentPlayerConversation(
					campaign.messages.map((entry) => ({
						id: entry.id,
						role: entry.role === "user" || entry.role === "ai" || entry.role === "npc" || entry.role === "system"
							? entry.role
							: "system",
						content: entry.content,
						speakerName: entry.speakerName,
						senderUserId: entry.senderUserId,
						timestamp: entry.timestamp.toISOString(),
					})),
					session.user.id,
				),
				[character.name],
			)}
		/>
	);
}
