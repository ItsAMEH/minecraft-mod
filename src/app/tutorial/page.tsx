/** Authenticated player guide for the platform's role-playing systems. */
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import AccountControls from "@/components/ui/AccountControls";
import { authOptions } from "@/lib/auth";

/**
 * Explains the campaign loop, player expression rules, combat, and persistent systems.
 * @returns The player tutorial page.
 * @sideEffects Reads the current authenticated session.
 */
export default async function TutorialPage() {
	const session = await getServerSession(authOptions);
	if (!session?.user?.id) {
		redirect("/api/auth/signin");
	}

	return (
		<main className="min-h-screen bg-slate-950 px-4 py-10 text-slate-100 sm:px-6 lg:px-8">
			<div className="mx-auto max-w-5xl">
				<AccountControls username={session.user.name ?? "Adventurer"} />

				<header className="mb-10 mt-8 border-b border-amber-200/15 pb-8">
					<p className="mb-3 text-sm font-semibold uppercase tracking-[0.28em] text-amber-300">The field guide</p>
					<h1 className="text-4xl font-semibold text-white sm:text-5xl">How to play</h1>
					<p className="mt-4 max-w-3xl text-base leading-7 text-slate-300">
						There is no menu of approved adventures waiting behind a curtain. Describe what your character does, says, thinks, risks, notices, or refuses. The world answers, and it remembers.
					</p>
				</header>

				<div className="grid gap-6 lg:grid-cols-2">
					<section className="rounded-xl border border-amber-300/25 bg-amber-300/5 p-6 sm:p-8">
						<p className="text-xs font-bold uppercase tracking-[0.22em] text-amber-300">01 · Begin the tale</p>
						<h2 className="mt-3 text-2xl font-semibold text-white">Make a character with a reason to move</h2>
						<p className="mt-3 text-sm leading-6 text-slate-300">Choose a name, class, and six ability scores. A character concept is optional: give the Dungeon Master a personal history, or let the campaign plot, class, and abilities suggest one.</p>
						<p className="mt-4 text-sm leading-6 text-slate-400">A SwordMaster might be a disgraced duelist, a caravan guard, or someone who simply refuses to lose another person. Numbers matter, but motive gives them somewhere to go.</p>
					</section>

					<section className="rounded-xl border border-slate-800 bg-slate-900/75 p-6 sm:p-8">
						<p className="text-xs font-bold uppercase tracking-[0.22em] text-amber-300">02 · Gather the company</p>
						<h2 className="mt-3 text-2xl font-semibold text-white">Host or join a campaign</h2>
						<p className="mt-3 text-sm leading-6 text-slate-300">Create a campaign with a setting, genre, and optional opening plot, or enter a six-character invite code. The waiting room is where the party gathers before somebody makes the brave mistake of saying, “I open the door.”</p>
						<p className="mt-4 text-sm leading-6 text-slate-400">Your opening plot is preserved in full for the Dungeon Master. The campaign header shows a compact summary so the story stays readable.</p>
					</section>

					<section className="rounded-xl border border-slate-800 bg-slate-900/75 p-6 sm:p-8">
						<p className="text-xs font-bold uppercase tracking-[0.22em] text-amber-300">03 · Speak freely</p>
						<h2 className="mt-3 text-2xl font-semibold text-white">There are no A, B, or C buttons</h2>
						<p className="mt-3 text-sm leading-6 text-slate-300">Type the action you actually want to attempt. You can negotiate, climb, lie, investigate, improvise, retreat, sing badly, or test whether the suspicious statue is load-bearing. Use three fields to keep your intentions clear:</p>
						<div className="mt-5 space-y-4">
							<div>
								<p className="text-xs font-bold uppercase tracking-[0.15em] text-amber-200 mb-2">Action</p>
								<p className="rounded-lg border border-slate-700 bg-slate-950/70 p-4 text-sm leading-6 text-slate-200">What your character <span className="text-amber-200 font-semibold">does</span> physically. Visible to everyone, including NPCs and the world.</p>
								<p className="rounded-lg border border-slate-700 bg-slate-950/70 p-4 text-sm leading-6 text-slate-200 mt-2"><span className="font-semibold text-amber-200">Example:</span> I circle the guardhouse and search for a second entrance without touching the gate.</p>
							</div>
							<div>
								<p className="text-xs font-bold uppercase tracking-[0.15em] text-amber-200 mb-2">Private Thought</p>
								<p className="rounded-lg border border-slate-700 bg-slate-950/70 p-4 text-sm leading-6 text-slate-200">What your character thinks <span className="text-amber-200 font-semibold">privately</span>. Visible in the campaign story, but NPCs cannot hear it and will not use it against you.</p>
								<p className="rounded-lg border border-slate-700 bg-slate-950/70 p-4 text-sm leading-6 text-slate-200 mt-2"><span className="font-semibold text-amber-200">Example:</span> That banner looks familiar. This could be a trap.</p>
							</div>
							<div>
								<p className="text-xs font-bold uppercase tracking-[0.15em] text-amber-200 mb-2">Dialogue</p>
								<p className="rounded-lg border border-slate-700 bg-slate-950/70 p-4 text-sm leading-6 text-slate-200">What your character <span className="text-amber-200 font-semibold">says aloud</span>. NPCs hear this, remember it, and may use it in conversation or later decisions.</p>
								<p className="rounded-lg border border-slate-700 bg-slate-950/70 p-4 text-sm leading-6 text-slate-200 mt-2"><span className="font-semibold text-amber-200">Example:</span> We are looking for someone who passed this way.</p>
							</div>
						</div>
						<p className="mt-4 text-xs text-slate-400 italic">Tip: Fill only what you need. Empty fields are fine. The system will remember exactly what you said and who heard it.</p>
					</section>

					<section className="rounded-xl border border-slate-800 bg-slate-900/75 p-6 sm:p-8">
						<p className="text-xs font-bold uppercase tracking-[0.22em] text-amber-300">04 · Expect consequences</p>
						<h2 className="mt-3 text-2xl font-semibold text-white">The world takes you literally</h2>
						<p className="mt-3 text-sm leading-6 text-slate-300">Weight, distance, timing, leverage, terrain, materials, injury, and fear all matter. A curved blade may catch in a thick skull. A bad lie may work once and ruin a relationship forever. Impossible actions fail in the world, not in a polite rules lecture.</p>
						<p className="mt-4 text-sm leading-6 text-slate-400">You are free to try. Freedom does not mean immunity from physics.</p>
					</section>

					<section className="rounded-xl border border-slate-800 bg-slate-900/75 p-6 sm:p-8">
						<p className="text-xs font-bold uppercase tracking-[0.22em] text-amber-300">05 · Survive the sharp bits</p>
						<h2 className="mt-3 text-2xl font-semibold text-white">Combat is turn by turn</h2>
						<p className="mt-3 text-sm leading-6 text-slate-300">When an encounter begins, initiative determines the order. The active combatant uses a Main Action, can describe a Bonus Action in chat, and ends the turn when ready. Non-active players cannot accidentally spend another character&apos;s turn.</p>
						<p className="mt-4 text-sm leading-6 text-slate-400">Roll Attack performs the local d20 arithmetic. The Dungeon Master narrates the result, but does not secretly reroll it.</p>
					</section>

					<section className="rounded-xl border border-slate-800 bg-slate-900/75 p-6 sm:p-8">
						<p className="text-xs font-bold uppercase tracking-[0.22em] text-amber-300">06 · Mind the kit</p>
						<h2 className="mt-3 text-2xl font-semibold text-white">Gear, money, and wear are real</h2>
						<p className="mt-3 text-sm leading-6 text-slate-300">Open Inventory to see equipment slots, equipped items, durability, and your purse. Weapons and armor can change your effective abilities, Armor Class, and attack totals. Damaged weapons become less reliable until maintained.</p>
						<p className="mt-4 text-sm leading-6 text-slate-400">Loot and currency are stored as game state, not merely decorative words in a story.</p>
					</section>

					<section className="rounded-xl border border-slate-800 bg-slate-900/75 p-6 sm:p-8 lg:col-span-2">
						<p className="text-xs font-bold uppercase tracking-[0.22em] text-amber-300">07 · Leave footprints</p>
						<h2 className="mt-3 text-2xl font-semibold text-white">The story remembers</h2>
						<p className="mt-3 max-w-3xl text-sm leading-6 text-slate-300">The Dungeon Master tracks the campaign&apos;s established people, promises, clues, factions, locations, consequences, dialogue, and discoveries. Older context is compacted into a continuity ledger while the complete transcript remains preserved.</p>
						<p className="mt-4 max-w-3xl text-sm leading-6 text-slate-400">When an old fact matters again, you may see a memory tag. When you make a promise, break a tool, frighten a witness, or leave a door open, expect the world to remember that too.</p>
						<div className="mt-5 border-l-2 border-amber-300/60 pl-4 text-sm italic leading-6 text-amber-100">Best advice: be specific. “I investigate” is useful. “I kneel in the mud and compare the fresh boot prints with the guard captain&apos;s left heel” is an invitation to make the world interesting.</div>
					</section>
				</div>
			</div>
		</main>
	);
}
