/** Generates and stores an icon for a catalog item owned through player inventory. */
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { classifyArtworkError, generateArtwork } from "@/lib/ai/artwork";
import { prisma } from "@/lib/prisma";

type RouteProps = { params: Promise<{ itemId: string }> };

/**
 * Returns a saved item icon or generates one after verifying inventory ownership.
 * @param request Authenticated POST request.
 * @param route Catalog item identifier.
 * @returns Item icon data URL or an HTTP error.
 * @sideEffects Calls Gemini and stores generated artwork once per catalog item.
 */
export async function POST(_request: Request, { params }: RouteProps): Promise<NextResponse> {
	const session = await getServerSession(authOptions);
	if (!session?.user?.id) {
		return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
	}
	const { itemId } = await params;
	const item = await prisma.item.findFirst({
		where: { id: itemId, inventoryItems: { some: { character: { userId: session.user.id } } } },
		select: { id: true, name: true, type: true, statModifiers: true, iconDataUrl: true },
	});
	if (!item) {
		return NextResponse.json({ error: "Inventory item not found." }, { status: 404 });
	}
	if (item.iconDataUrl) {
		return NextResponse.json({ image: item.iconDataUrl });
	}

	try {
		const modifiers = typeof item.statModifiers === "object" && item.statModifiers !== null
			? JSON.stringify(item.statModifiers)
			: "{}";
		const image = await generateArtwork(`Square isolated item icon for a fantasy role-playing game inventory: ${item.name}, type ${item.type}, visual properties ${modifiers}. The object is centered, fully visible, richly rendered materials, painterly game inventory icon, dark restrained background, no hands, no text, no border.`, "square");
		await prisma.item.updateMany({ where: { id: item.id, iconDataUrl: null }, data: { iconDataUrl: image } });
		const saved = await prisma.item.findUnique({ where: { id: item.id }, select: { iconDataUrl: true } });
		return NextResponse.json({ image: saved?.iconDataUrl ?? image });
	} catch (error) {
		const failure = classifyArtworkError(error);
		return NextResponse.json({ error: failure.message }, { status: failure.status });
	}
}