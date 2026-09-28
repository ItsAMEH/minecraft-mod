/** Authenticated character inventory and selection page. */
import Link from "next/link";
import Image from "next/image";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import AccountControls from "@/components/ui/AccountControls";
import { deleteCharacter } from "@/app/actions/createCharacter";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

/**
 * Lists the user's characters and their campaign assignment state.
 * @returns Character cards with selection, campaign, and deletion controls.
 * @sideEffects Reads authenticated user and character records.
 */
export default async function CharactersPage() {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    redirect("/api/auth/signin");
  }

  const characters = await prisma.character.findMany({
    where: { userId: session.user.id },
    include: { campaign: { select: { id: true, name: true, status: true } } },
    orderBy: { created_at: "desc" },
  });

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-10 text-slate-100 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-5xl">
        <AccountControls username={session.user.name ?? "Adventurer"} />

        <header className="mt-8 mb-8 border-b border-amber-200/15 pb-6">
          <p className="mb-3 text-sm font-semibold uppercase tracking-[0.3em] text-amber-300">
            Your adventurers
          </p>
          <div className="flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
            <div>
              <h1 className="text-4xl font-semibold tracking-tight text-white sm:text-5xl">
                Choose your character
              </h1>
              <p className="mt-4 max-w-2xl text-base leading-7 text-slate-400">
                Create a new hero or choose an unassigned character for your next campaign.
              </p>
            </div>
            <Link
              href="/create-character"
              className="inline-flex shrink-0 rounded-lg bg-amber-300 px-5 py-3 text-sm font-bold uppercase tracking-widest text-slate-950 hover:bg-amber-200"
            >
              Create new character
            </Link>
          </div>
        </header>

        {characters.length === 0 ? (
          <section className="rounded-2xl border border-dashed border-slate-700 bg-slate-900/60 p-10 text-center">
            <h2 className="text-2xl font-semibold text-white">No characters yet</h2>
            <p className="mt-3 text-slate-400">Create your first adventurer to enter the world.</p>
            <Link
              href="/create-character"
              className="mt-6 inline-flex rounded-lg bg-amber-300 px-5 py-3 text-sm font-bold uppercase tracking-widest text-slate-950 hover:bg-amber-200"
            >
              Create character
            </Link>
          </section>
        ) : (
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {characters.map((character) => {
              const isAvailable = !character.campaign_id;

              return (
                <article
                  key={character.id}
                  className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6 shadow-2xl shadow-black/20"
                >
                  <div className="relative mb-5 aspect-[4/3] overflow-hidden rounded-lg border border-slate-800 bg-slate-950">
                    {character.portraitDataUrl ? <Image src={character.portraitDataUrl} alt={`${character.name} portrait`} fill unoptimized sizes="(max-width: 640px) 100vw, 33vw" className="object-cover object-[center_35%]" /> : <div className="flex h-full items-center justify-center text-4xl font-semibold text-amber-200">{character.name.slice(0, 1).toLocaleUpperCase()}</div>}
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="text-xl font-semibold text-white">{character.name}</h2>
                      <p className="mt-1 text-sm text-slate-400">
                        Level {character.level} {character.class}
                      </p>
                    </div>
                    <span className="rounded-full bg-amber-300/10 px-2 py-1 text-xs font-bold text-amber-300">
                      {isAvailable ? "Available" : "Assigned"}
                    </span>
                  </div>

                  <details className="mt-4 border-t border-slate-800 pt-3">
                    <summary className="cursor-pointer list-none text-xs font-bold uppercase tracking-widest text-amber-200">View character</summary>
                    <dl className="mt-4 grid grid-cols-2 gap-x-5 gap-y-2 text-sm">
                      {[["STR", character.strength], ["DEX", character.dexterity], ["CON", character.constitution], ["INT", character.intelligence], ["WIS", character.wisdom], ["CHA", character.charisma]].map(([label, value]) => <div key={label} className="flex justify-between"><dt className="text-slate-500">{label}</dt><dd className="font-semibold text-slate-200">{value as number}/20</dd></div>)}
                    </dl>
                    {character.description ? <p className="mt-4 text-sm leading-6 text-slate-400">{character.description}</p> : null}
                  </details>

                  <div className="mt-5 grid grid-cols-2 gap-3 text-sm">
                    <div className="rounded-lg bg-slate-950/70 p-3">
                      <p className="text-xs uppercase text-slate-500">HP</p>
                      <p className="mt-1 font-semibold text-white">
                        {character.hp_current}/{character.hp_max}
                      </p>
                    </div>
                    <div className="rounded-lg bg-slate-950/70 p-3">
                      <p className="text-xs uppercase text-slate-500">AC</p>
                      <p className="mt-1 font-semibold text-white">{character.armor_class}</p>
                    </div>
                  </div>

                  {isAvailable ? (
                    <div className="mt-5 space-y-3">
                      <Link
                        href={`/lobby?characterId=${encodeURIComponent(character.id)}`}
                        className="inline-flex w-full justify-center rounded-lg border border-amber-300/60 px-4 py-3 text-xs font-bold uppercase tracking-widest text-amber-200 hover:bg-amber-300 hover:text-slate-950"
                      >
                        Use for a campaign
                      </Link>
                      <form action={deleteCharacter.bind(null, character.id)}>
                        <button
                          type="submit"
                          className="w-full rounded-lg px-4 py-2 text-xs font-bold uppercase tracking-widest text-red-300 hover:bg-red-950/40 hover:text-red-200"
                        >
                          Delete character
                        </button>
                      </form>
                    </div>
                  ) : (
                    <div className="mt-5 space-y-3">
                      {character.campaign ? (
                        <Link
                          href={
                            character.campaign.status === "active"
                              ? `/waiting-room?id=${encodeURIComponent(character.campaign.id)}`
                              : "/lobby"
                          }
                          className="inline-flex w-full justify-center rounded-lg border border-emerald-300/50 px-4 py-3 text-xs font-bold uppercase tracking-widest text-emerald-200 hover:bg-emerald-300 hover:text-slate-950"
                        >
                          Open {character.campaign.name}
                        </Link>
                      ) : (
                        <p className="text-sm text-slate-500">Campaign assigned</p>
                      )}
                      <form action={deleteCharacter.bind(null, character.id)}>
                        <button
                          type="submit"
                          className="w-full rounded-lg px-4 py-2 text-xs font-bold uppercase tracking-widest text-red-300 hover:bg-red-950/40 hover:text-red-200"
                        >
                          Delete character
                        </button>
                      </form>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </main>
  );
}
