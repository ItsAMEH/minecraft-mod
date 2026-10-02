/** Read-only directory of every campaign and character for authenticated admins. */
import { getServerSession } from "next-auth";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import CampaignConversation from "./CampaignConversation";

/**
 * Loads and displays the global campaign and character directory.
 * @returns Read-only campaign and character records for an admin session.
 * @sideEffects Reads all campaign and character records from PostgreSQL.
 */
export default async function AdminPage() {
	const session = await getServerSession(authOptions);
	if (!session?.user?.id) {
		redirect("/api/auth/signin?callbackUrl=%2Fadmin");
	}
	if (!session.user.isAdmin) {
		notFound();
	}

	const [campaigns, characters] = await Promise.all([
		prisma.campaign.findMany({
			include: {
				host: { select: { name: true, username: true } },
				characters: {
					select: { id: true, name: true, class: true, level: true },
					orderBy: { name: "asc" },
				},
				_count: { select: { messages: true, facts: true } },
			},
			orderBy: { name: "asc" },
		}),
		prisma.character.findMany({
			include: {
				user: { select: { name: true, username: true } },
				campaign: { select: { name: true } },
			},
			orderBy: { name: "asc" },
		}),
	]);

	return (
		<main className="min-h-screen bg-slate-950 px-4 py-10 text-slate-100 sm:px-6 lg:px-8">
			<div className="mx-auto max-w-6xl">
				<Link href="/" className="text-sm font-semibold text-amber-200 hover:text-amber-100">Back to platform</Link>
				<header className="mt-6 flex flex-wrap items-end justify-between gap-5 border-b border-amber-200/15 pb-6">
					<div>
						<p className="mb-2 text-xs font-bold uppercase tracking-[0.2em] text-emerald-300">Read-only administration</p>
						<h1 className="text-3xl font-semibold text-white">Campaign and character directory</h1>
					</div>
					<p className="text-sm text-slate-400">{campaigns.length} campaigns · {characters.length} characters</p>
				</header>

				<section className="mt-8" aria-labelledby="campaigns-heading">
					<div className="mb-4 flex items-baseline justify-between gap-4">
						<h2 id="campaigns-heading" className="text-xl font-semibold text-white">All campaigns</h2>
						<span className="text-xs uppercase tracking-wider text-slate-500">Active and closed</span>
					</div>
					{campaigns.length === 0 ? <p className="border-y border-slate-800 py-5 text-sm text-slate-400">No campaigns have been created.</p> : (
						<div className="divide-y divide-slate-800 border-y border-slate-800">
							{campaigns.map((campaign) => (
								<article key={campaign.id} className="grid gap-3 py-5 md:grid-cols-[minmax(0,1fr)_12rem_8rem]">
									<div>
										<h3 className="font-semibold text-white">{campaign.name}</h3>
										<p className="mt-1 text-sm text-slate-400">{campaign.current_setting || "No setting"}{campaign.genre ? ` · ${campaign.genre}` : ""}</p>
										{campaign.plot ? <p className="mt-2 max-w-3xl whitespace-pre-wrap text-sm leading-6 text-slate-500">{campaign.plot}</p> : null}
										<p className="mt-2 text-xs text-slate-500">Host: {campaign.host?.name ?? campaign.host?.username ?? "Unassigned"} · {campaign._count.messages} messages · {campaign._count.facts} facts</p>
									</div>
									<div>
										<p className="text-xs font-bold uppercase tracking-wider text-slate-500">Party · {campaign.characters.length}/6</p>
										{campaign.characters.length > 0 ? <ul className="mt-2 space-y-1 text-sm text-slate-300">{campaign.characters.map((character) => <li key={character.id}>{character.name} · Lv {character.level} {character.class}</li>)}</ul> : <p className="mt-2 text-sm text-slate-500">No assigned characters</p>}
									</div>
									<p className="text-sm capitalize text-slate-400">{campaign.status}</p>
									<div className="md:col-span-3">
										<CampaignConversation campaignId={campaign.id} messageCount={campaign._count.messages} />
									</div>
								</article>
							))}
						</div>
					)}
				</section>

				<section className="mt-10" aria-labelledby="characters-heading">
					<div className="mb-4 flex items-baseline justify-between gap-4">
						<h2 id="characters-heading" className="text-xl font-semibold text-white">All characters</h2>
						<span className="text-xs uppercase tracking-wider text-slate-500">Including unassigned</span>
					</div>
					{characters.length === 0 ? <p className="border-y border-slate-800 py-5 text-sm text-slate-400">No characters have been created.</p> : (
						<div className="overflow-x-auto border-y border-slate-800">
							<table className="w-full min-w-[760px] text-left text-sm">
								<thead className="text-xs uppercase tracking-wider text-slate-500">
									<tr><th className="py-3 pr-4 font-semibold">Character</th><th className="py-3 pr-4 font-semibold">Owner</th><th className="py-3 pr-4 font-semibold">Campaign</th><th className="py-3 pr-4 font-semibold">Level / class</th><th className="py-3 pr-4 font-semibold">HP</th><th className="py-3 font-semibold">AC</th></tr>
								</thead>
								<tbody className="divide-y divide-slate-800">
									{characters.map((character) => (
										<tr key={character.id}>
											<td className="py-3 pr-4 font-semibold text-white">{character.name}</td>
											<td className="py-3 pr-4 text-slate-300">{character.user?.name ?? character.user?.username ?? "Unassigned"}</td>
											<td className="py-3 pr-4 text-slate-300">{character.campaign?.name ?? "None"}</td>
											<td className="py-3 pr-4 text-slate-300">{character.level} · {character.class}</td>
											<td className="py-3 pr-4 text-slate-300">{character.hp_current}/{character.hp_max}</td>
											<td className="py-3 text-slate-300">{character.armor_class}</td>
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)}
				</section>
			</div>
		</main>
	);
}