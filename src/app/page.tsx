/** Authenticated campaign dashboard and primary application entry point. */
import Link from "next/link";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import AccountControls from "@/components/ui/AccountControls";
import { authOptions } from "@/lib/auth";

/**
 * Renders the authenticated introduction to the platform and its game loop.
 * @returns Welcome page with platform context and entry points for players.
 * @sideEffects Reads the current authenticated session.
 */
export default async function HomePage() {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    redirect("/api/auth/signin");
  }

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-10 text-slate-100 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-5xl">
        <AccountControls username={session.user.name ?? "Adventurer"} />
        <header className="mb-10 mt-8 border-b border-amber-200/15 pb-8">
          <p className="mb-3 text-sm font-semibold uppercase tracking-[0.25em] text-amber-300">Welcome to the platform</p>
          <h1 className="text-4xl font-semibold tracking-[0.04em] text-white sm:text-5xl">Your story starts here</h1>
          <p className="mt-4 max-w-3xl text-base leading-7 text-slate-300">
            This is a persistent tabletop role-playing world powered by an AI Dungeon Master. Create a character, gather a party, choose a world, and shape the adventure through open-ended decisions.
          </p>
        </header>

        <section className="grid gap-5 md:grid-cols-3">
          <article className="rounded-xl border border-slate-800 bg-slate-900/80 p-6">
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">Create</p>
            <h2 className="mt-3 text-xl font-semibold text-white">Build your adventurer</h2>
            <p className="mt-2 text-sm leading-6 text-slate-400">Shape a character with a concept, abilities, equipment, and a reason to enter the world.</p>
          </article>
          <article className="rounded-xl border border-slate-800 bg-slate-900/80 p-6">
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">Gather</p>
            <h2 className="mt-3 text-xl font-semibold text-white">Find your party</h2>
            <p className="mt-2 text-sm leading-6 text-slate-400">Host a campaign or join one with an invite code, then assemble up to six players.</p>
          </article>
          <article className="rounded-xl border border-slate-800 bg-slate-900/80 p-6">
            <p className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">Play</p>
            <h2 className="mt-3 text-xl font-semibold text-white">Choose what happens</h2>
            <p className="mt-2 text-sm leading-6 text-slate-400">Describe your actions freely. The Dungeon Master remembers consequences, relationships, gear, and the story your party creates.</p>
          </article>
        </section>

        <section className="mt-8 flex flex-wrap gap-3 border-t border-slate-800 pt-6">
          <Link href="/characters" className="rounded-lg border border-slate-700 px-5 py-3 text-sm font-bold uppercase tracking-widest text-slate-200 hover:border-amber-300 hover:text-amber-200">Meet your characters</Link>
          <Link href="/lobby" className="rounded-lg bg-amber-300 px-5 py-3 text-sm font-bold uppercase tracking-widest text-slate-950 hover:bg-amber-200">Enter the lobby</Link>
          {session.user.isAdmin ? <Link href="/admin" className="rounded-lg border border-emerald-300/60 px-5 py-3 text-sm font-bold uppercase tracking-widest text-emerald-200 hover:bg-emerald-300 hover:text-slate-950">Admin directory</Link> : null}
        </section>
      </div>
    </main>
  );
}
