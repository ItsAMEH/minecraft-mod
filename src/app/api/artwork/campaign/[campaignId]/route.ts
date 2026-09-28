/** Generates and stores visual environment art for an accessible campaign. */
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { classifyArtworkError, generateArtwork } from "@/lib/ai/artwork";
import { prisma } from "@/lib/prisma";

type RouteProps = { params: Promise<{ campaignId: string }> };

/**
 * Returns saved campaign art or generates it from persisted campaign context.
 * @param request Authenticated POST request.
 * @param route Campaign route identifier.
 * @returns Campaign background data URL or an HTTP error.
 * @sideEffects Calls Gemini and stores generated artwork once per campaign.
 */
export async function POST(_request: Request, { params }: RouteProps): Promise<NextResponse> {
	const session = await getServerSession(authOptions);
	if (!session?.user?.id) {
		return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
	}
	const { campaignId } = await params;
	const campaign = await prisma.campaign.findFirst({
		where: {
			id: campaignId,
			status: "active",
			OR: [{ hostId: session.user.id }, { characters: { some: { userId: session.user.id } } }],
		},
		select: { id: true, name: true, current_setting: true, genre: true, plot: true, backgroundDataUrl: true },
	});
	if (!campaign) {
		return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
	}
	if (campaign.backgroundDataUrl) {
		return NextResponse.json({ image: campaign.backgroundDataUrl });
	}

	try {
		const context = [campaign.genre, campaign.current_setting, campaign.plot?.slice(0, 1800)].filter(Boolean).join(". ");
		const image = await generateArtwork(`Wide cinematic environment concept art for campaign ${campaign.name}. Base the landscape, architecture, atmosphere, and visual motifs on this complete campaign context: ${context || "an original high fantasy adventure"}. No characters in foreground; leave dark readable negative space for interface text.`, "landscape");
		await prisma.campaign.updateMany({ where: { id: campaign.id, backgroundDataUrl: null }, data: { backgroundDataUrl: image } });
		const saved = await prisma.campaign.findUnique({ where: { id: campaign.id }, select: { backgroundDataUrl: true } });
		return NextResponse.json({ image: saved?.backgroundDataUrl ?? image });
	} catch (error) {
		const failure = classifyArtworkError(error);
		return NextResponse.json({ error: failure.message }, { status: failure.status });
	}
}