/** Active campaign directory with start, continue, close, and leave actions. */
import Link from "next/link";
import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { closeCampaign, leaveCampaign } from "@/app/actions/campaignActions";
import AccountControls from "@/components/ui/AccountControls";
import CampaignCardArtwork from "@/components/ui/CampaignCardArtwork";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

/**
 * Lists active campaigns the signed-in user hosts or has joined.
 * @returns Campaign cards with state-appropriate navigation and lifecycle actions.
 * @sideEffects Reads the authenticated session and campaign records.
 */
export default async function ActiveCampaignsPage() {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    redirect("/api/auth/signin");
  }

  const campaigns = await prisma.campaign.findMany({
    where: {
      status: "active",
      OR: [
        { hostId: session.user.id },
        { characters: { some: { userId: session.user.id } } },
      ],
    },
    include: {
      host: { select: { name: true, username: true } },
      characters: true,
      messages: { orderBy: { timestamp: "desc" }, take: 1 },
    },
    orderBy: { name: "asc" },
  });

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-10 text-slate-100 sm:px-6 lg:px-8">
      <div className="mx-auto max-w-5xl">
        <AccountControls username={session.user.name ?? "Adventurer"} />
        <header className="mb-8 mt-8 border-b border-amber-200/15 pb-6">
          <p className="mb-3 text-sm font-semibold uppercase tracking-[0.24em] text-amber-300">Your campaigns</p>
          <h1 className="text-4xl font-semibold tracking-[0.04em] text-white sm:text-5xl">Active campaigns</h1>
        </header>

        <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 sm:p-8">
          <div className="flex items-end justify-between gap-4 border-b border-slate-800 pb-5">
            <div><p className="text-sm font-semibold uppercase tracking-[0.2em] text-amber-300">Campaign roster</p><h2 className="mt-2 text-2xl font-semibold text-white">Current adventures</h2></div>
            <p className="text-sm text-slate-400">{campaigns.length} active</p>
          </div>

          {campaigns.length > 0 ? (
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              {campaigns.map((campaign) => {
                const hasStarted = campaign.messages.length > 0;
                const isHost = campaign.hostId === session.user.id;
                return (
                  <CampaignCardArtwork key={campaign.id} campaignId={campaign.id} initialImage={campaign.backgroundDataUrl}>
                    <div className="flex items-start justify-between gap-4">
                      <div><h3 className="font-semibold text-white">{campaign.name}</h3><p className="mt-1 text-sm text-slate-400">Host: {campaign.host?.name ?? campaign.host?.username ?? "Unknown"}</p></div>
                      <span className="shrink-0 text-sm font-semibold text-amber-300">{campaign.characters.length} / 6</span>
                    </div>
                    <div className="mt-5 flex flex-wrap gap-3">
                      <Link
                        href={hasStarted
                          ? `/session?campaignId=${encodeURIComponent(campaign.id)}`
                          : `/waiting-room?id=${encodeURIComponent(campaign.id)}`}
                        className="inline-flex rounded-lg border border-amber-300/60 px-4 py-2 text-xs font-bold uppercase tracking-widest text-amber-200 hover:bg-amber-300 hover:text-slate-950"
                      >
                        {hasStarted ? "Continue Campaign" : "Start Campaign"}
                      </Link>
                      <Link href={`/waiting-room?id=${encodeURIComponent(campaign.id)}`} className="inline-flex rounded-lg border border-slate-700 px-4 py-2 text-xs font-bold uppercase tracking-widest text-slate-300 hover:border-slate-500 hover:text-white">Lobby</Link>
                    </div>
                    {isHost ? (
                      <form action={closeCampaign.bind(null, campaign.id)} className="mt-4"><button type="submit" className="text-xs font-bold uppercase tracking-widest text-red-300 hover:text-red-200">Close campaign</button></form>
                    ) : (
                      <form action={leaveCampaign.bind(null, campaign.id)} className="mt-4"><button type="submit" className="text-xs font-bold uppercase tracking-widest text-slate-400 hover:text-slate-200">Leave campaign</button></form>
                    )}
                  </CampaignCardArtwork>
                );
              })}
            </div>
          ) : (
            <p className="mt-5 rounded-lg bg-slate-950/60 px-4 py-4 text-sm text-slate-400">You are not part of an active campaign yet.</p>
          )}
        </section>
      </div>
    </main>
  );
}
