/** Generates an authenticated, unsaved character portrait for the creation form. */
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { classifyArtworkError, generateArtwork } from "@/lib/ai/artwork";

/**
 * Creates a portrait from the signed-in player's visual description.
 * @param request JSON body containing a portrait description.
 * @returns Generated portrait data URL or a validation/provider error.
 * @sideEffects Calls the configured Gemini image model.
 */
export async function POST(request: Request): Promise<NextResponse> {
	const session = await getServerSession(authOptions);
	if (!session?.user?.id) {
		return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
	}

	let body: { prompt?: unknown };
	try {
		body = await request.json() as { prompt?: unknown };
	} catch {
		return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
	}
	if (typeof body.prompt !== "string" || body.prompt.trim().length < 8 || body.prompt.length > 800) {
		return NextResponse.json({ error: "Describe the portrait in at least 8 characters (up to 800)." }, { status: 400 });
	}

	try {
		const image = await generateArtwork(`Fantasy character portrait based on: ${body.prompt.trim()}`, "portrait");
		return NextResponse.json({ image });
	} catch (error) {
		const failure = classifyArtworkError(error);
		return NextResponse.json({ error: failure.message }, { status: failure.status });
	}
}