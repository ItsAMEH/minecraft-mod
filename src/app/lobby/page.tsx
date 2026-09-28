/** Campaign creation and invite-code joining interface. */
import Link from "next/link";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import {
	createCampaignFromForm,
	joinCampaign,
} from "@/app/actions/campaignActions";
import AccountControls from "@/components/ui/AccountControls";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

type LobbyPageProps = {
	searchParams: Promise<{ code?: string; characterId?: string }>;
};

/**
 * Shows campaign creation and invite-based joining paths to an authenticated user.
 * @param searchParams Optional invite code and character selection.
 * @returns Lobby page with campaign and unassigned character data.
 * @sideEffects Reads authentication and Prisma campaign/character records.
 */
export default async function LobbyPage({ searchParams }: LobbyPageProps) {
	const session = await getServerSession(authOptions);
	if (!session?.user?.id) {
		redirect("/api/auth/signin");
	}

	const params = await searchParams;
	const inviteCode = params.code?.trim().toUpperCase();
	const [campaign, characters] = await Promise.all([
		inviteCode
			? prisma.campaign.findUnique({ where: { inviteCode }, include: { characters: true } })
			: Promise.resolve(null),
		prisma.character.findMany({
			where: { userId: session.user.id, campaign_id: null },
			orderBy: { name: "asc" },
		}),
	]);
	const selectedCharacter = characters.find((character) => character.id === params.characterId);

	return (
		<main className="min-h-screen bg-slate-950 px-4 py-10 text-slate-100 sm:px-6 lg:px-8">
			<div className="mx-auto max-w-5xl">
				<AccountControls username={session.user.name ?? "Adventurer"} />
				<header className="mb-10 mt-8 border-b border-amber-200/15 pb-6">
					<p className="mb-3 text-sm font-semibold uppercase tracking-[0.24em] text-amber-300">The gathering place</p>
					<h1 className="text-4xl font-semibold tracking-[0.04em] text-white sm:text-5xl">Choose your next step</h1>
					<p className="mt-4 max-w-2xl text-base leading-7 text-slate-400">
						Open a campaign for your party or join an existing adventure with its invite code.
					</p>
				</header>

				{campaign ? (
					<section className="mb-8 rounded-xl border border-emerald-400/30 bg-emerald-950/30 p-6">
						<p className="text-sm font-semibold uppercase tracking-[0.2em] text-emerald-300">Campaign found</p>
						<h2 className="mt-2 text-2xl font-semibold text-white">{campaign.name}</h2>
						<p className="mt-2 text-sm text-slate-400">{campaign.characters.length} of 6 party places are occupied.</p>
						{campaign.status !== "active" ? (
							<p className="mt-4 text-sm text-red-200">This campaign is closed.</p>
						) : campaign.characters.length >= 6 ? (
							<p className="mt-4 text-sm text-red-200">This campaign lobby is full.</p>
						) : characters.length > 0 ? (
							<div className="mt-5 space-y-3">
								{(selectedCharacter ? [selectedCharacter] : characters).map((character) => (
									<form key={character.id} action={joinCampaign.bind(null, campaign.id, character.id)} className="flex items-center justify-between gap-4 rounded-lg border border-slate-700 bg-slate-950/70 p-4">
										<div><p className="font-semibold text-white">{character.name}</p><p className="text-sm text-slate-400">{character.class}</p></div>
										<button type="submit" className="rounded-lg bg-emerald-300 px-4 py-2 text-xs font-bold uppercase tracking-widest text-slate-950 hover:bg-emerald-200">Join</button>
									</form>
								))}
							</div>
						) : (
							<p className="mt-4 text-sm text-slate-300">Create an unassigned character before joining.</p>
						)}
					</section>
				) : inviteCode ? (
					<p role="alert" className="mb-8 rounded-lg border border-red-400/30 bg-red-950/40 px-4 py-3 text-sm text-red-200">No active campaign was found for that invite code.</p>
				) : null}

				<div className="grid gap-6 lg:grid-cols-2">
					<section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6">
						<p className="text-sm font-semibold uppercase tracking-[0.2em] text-amber-300">Existing campaign</p>
						<h2 className="mt-2 text-2xl font-semibold text-white">Join with a code</h2>
						<p className="mt-3 text-sm leading-6 text-slate-400">Enter the six-character invite code shared by the host.</p>
						<Link href="/join" className="mt-6 inline-flex rounded-lg border border-amber-300/60 px-5 py-3 text-sm font-bold uppercase tracking-widest text-amber-200 hover:bg-amber-300 hover:text-slate-950">Enter invite code</Link>
					</section>

					<section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6">
						<p className="text-sm font-semibold uppercase tracking-[0.2em] text-amber-300">New campaign</p>
						<h2 className="mt-2 text-2xl font-semibold text-white">Create a lobby</h2>
						<form action={createCampaignFromForm} className="mt-5 space-y-4">
							{selectedCharacter ? <div className="rounded-lg border border-amber-300/30 bg-amber-300/10 px-4 py-3 text-sm text-amber-100">Creating with: <span className="font-semibold">{selectedCharacter.name}</span><input type="hidden" name="characterId" value={selectedCharacter.id} /></div> : null}
							<input name="name" type="text" required placeholder="Campaign name" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-white outline-none focus:border-amber-300" />
							<input name="setting" type="text" placeholder="World setting" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-white outline-none focus:border-amber-300" />
							<input name="genre" type="text" placeholder="Genre" className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-white outline-none focus:border-amber-300" />
							<textarea name="plot" rows={4} placeholder="Opening plot (optional)" className="w-full resize-none rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-white outline-none focus:border-amber-300" />
							<button type="submit" className="w-full rounded-lg bg-amber-300 px-5 py-3 text-sm font-bold uppercase tracking-widest text-slate-950 hover:bg-amber-200">Create campaign</button>
						</form>
						{characters.length === 0 ? <p className="mt-4 text-sm text-slate-400">No unassigned character is available to host. <Link className="text-amber-200 underline" href="/create-character">Create one first.</Link></p> : null}
					</section>
				</div>
			</div>
		</main>
	);
}
