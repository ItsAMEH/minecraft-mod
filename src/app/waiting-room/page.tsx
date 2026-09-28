/** Server-rendered pre-game party staging page. */
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import AccountControls from "@/components/ui/AccountControls";

type WaitingRoomPageProps = {
  searchParams: Promise<{
    id?: string;
  }>;
};

/**
 * Displays campaign invite details and the current six-player roster.
 * @param searchParams Query object containing the campaign ID.
 * @returns Waiting-room UI or a not-found/auth redirect.
 * @sideEffects Reads the authenticated session and campaign relations.
 */
export default async function WaitingRoomPage({
  searchParams,
}: WaitingRoomPageProps) {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    redirect("/api/auth/signin");
  }

  const { id } = await searchParams;

  if (!id) {
    notFound();
  }

  const campaign = await prisma.campaign.findUnique({
    where: { id },
    include: { characters: true, host: true },
  });

  if (!campaign) {
    notFound();
  }

  const isHost = session.user.id === campaign.hostId;

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-10 text-slate-100 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-5xl">
        <AccountControls username={session.user.name ?? "Adventurer"} />
        <header className="mb-8 border-b border-amber-200/15 pb-6 text-center">
          <p className="mb-3 text-sm font-semibold uppercase tracking-[0.3em] text-amber-300">
            Before the adventure
          </p>
          <h1 className="text-4xl font-semibold tracking-tight text-white sm:text-5xl">
            The waiting room
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-base leading-7 text-slate-400">
            {isHost
              ? "Share the invitation code and gather your party before setting out."
              : "Your Dungeon Master is gathering the party. The adventure will begin soon."}
          </p>
        </header>

        <section className="rounded-2xl border border-amber-300/30 bg-gradient-to-br from-amber-300/15 via-slate-900 to-slate-900 p-8 text-center shadow-2xl shadow-black/30 sm:p-12">
          <p className="text-xs font-bold uppercase tracking-[0.35em] text-amber-300">
            Campaign invitation code
          </p>
          <p className="mt-5 text-5xl font-bold tracking-[0.3em] text-white sm:text-7xl">
            {campaign.inviteCode}
          </p>
          <p className="mt-5 text-sm text-slate-400">
            Give this code to the players who will join your campaign.
          </p>
        </section>

        <section className="mt-8 rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-2xl shadow-black/20 sm:p-8">
          <div className="flex flex-col justify-between gap-3 border-b border-slate-800 pb-5 sm:flex-row sm:items-end">
            <div>
              <p className="text-sm font-semibold uppercase tracking-[0.2em] text-amber-300">
                {campaign.name}
              </p>
              <h2 className="mt-2 text-2xl font-semibold text-white">Party assembly</h2>
            </div>
            <p className="text-lg font-semibold text-slate-300">
              {campaign.characters.length} / 6 Players Joined
            </p>
          </div>

          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {campaign.characters.map((character) => (
              <article
                key={character.id}
                className="rounded-xl border border-slate-800 bg-slate-950/70 p-5"
              >
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-semibold text-white">{character.name}</h3>
                  <span className="rounded-full bg-amber-300/10 px-2 py-1 text-xs font-bold text-amber-300">
                    Lv. {character.level}
                  </span>
                </div>
                <p className="mt-2 text-sm text-slate-400">{character.class}</p>
              </article>
            ))}

            {Array.from({ length: 6 - campaign.characters.length }, (_, index) => (
              <div
                key={`empty-slot-${index}`}
                className="rounded-xl border border-dashed border-slate-700 bg-slate-950/30 p-5"
              >
                <p className="text-sm text-slate-600">Waiting for adventurer...</p>
              </div>
            ))}
          </div>

          {isHost ? (
            <div className="mt-8 flex justify-end border-t border-slate-800 pt-6">
              <Link
                href={`/session?campaignId=${encodeURIComponent(campaign.id)}`}
                className="rounded-lg bg-amber-300 px-6 py-3 text-sm font-bold uppercase tracking-[0.2em] text-slate-950 transition hover:bg-amber-200 focus:outline-none focus:ring-2 focus:ring-amber-300 focus:ring-offset-2 focus:ring-offset-slate-900"
              >
                Start Game
              </Link>
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
}
