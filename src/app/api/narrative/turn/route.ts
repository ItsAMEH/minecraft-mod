// src/app/api/narrative/turn/route.ts
/** Stage 5 assumption: session ownership is verified against the authenticated user before director access. */

import { z } from "zod";
import { getServerSession } from "next-auth";
import { authOptions } from "@/lib/auth";
import { turnRequestSchema } from "@/lib/narrative/domain/schemas";
import { getDirector } from "@/lib/narrative/server/container";
import { StaleStateError } from "@/lib/narrative/director/transaction";
import { ContextBudgetExceededError } from "@/lib/narrative/domain/types";
import type { NarrativeContext } from "@/lib/narrative/director/contracts";

/** Scene context used when a caller omits the optional `context` field. */
const DEFAULT_NARRATIVE_CONTEXT: NarrativeContext = {
	tickSeconds: 1,
	rawTension: 0,
	entities: [],
	location: "unknown",
	timePhase: "unknown",
	tags: [],
};

/**
 * Validates and delegates one player turn to the narrative director.
 * @param request HTTP request containing the strict turn body.
 * @returns JSON turn result or a typed HTTP error response.
 */
export async function POST(request: Request): Promise<Response> {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ error: "Request body must contain valid JSON" }, { status: 400 });
	}

	const parsed = turnRequestSchema.safeParse(body);
	if (!parsed.success) {
		return Response.json(
			{ error: "Invalid turn request", issues: parsed.error.issues },
			{ status: 400 },
		);
	}

	const session = await getServerSession(authOptions);
	if (!session?.user?.id) {
		return Response.json({ error: "Authentication is required" }, { status: 401 });
	}
	try {
		const input = {
			sessionId: parsed.data.sessionId,
			type: parsed.data.inputType,
			rawText: parsed.data.content,
			tick: parsed.data.tick,
		};
		const director = await getDirector(input.sessionId, session.user.id);
		const result = await director.processTurn(input, parsed.data.context ?? DEFAULT_NARRATIVE_CONTEXT);
		return Response.json(result);
	} catch (error) {
		if (error instanceof StaleStateError) {
			return Response.json({ error: error.message }, { status: 409 });
		}
		if (error instanceof ContextBudgetExceededError) {
			return Response.json({ error: error.message }, { status: 422 });
		}
		if (error instanceof z.ZodError) {
			return Response.json({ error: "Narrative validation failed", issues: error.issues }, { status: 400 });
		}
		if (error instanceof Error && error.message === "Narrative session was not found") {
			return Response.json({ error: error.message }, { status: 404 });
		}
		return Response.json({ error: "Narrative turn could not be completed" }, { status: 500 });
	}
}