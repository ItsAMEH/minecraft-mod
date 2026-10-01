import "server-only";
/** Embeds and persists structured campaign facts extracted from Dungeon Master responses. */
import type { Prisma } from "@prisma/client";
import type { ParsedFact } from "@/lib/ai/facts";
import { createGeminiEmbedder } from "@/lib/narrative/llm/provider";
import { RETRIEVAL_EMBED_DIMENSION } from "@/lib/ai/memoryRetrieval";

/** One fact paired with its precomputed embedding, ready for a fast database-only transaction. */
export interface EmbeddedFact {
	fact: ParsedFact;
	embedding: number[] | null;
}

/**
 * Embeds each new fact before any database transaction begins, keeping Gemini I/O outside the write transaction.
 * @param newFacts Validated facts parsed from the current turn's response.
 * @param apiKey Gemini API key; embedding is skipped (facts still saved lexical-only) when absent.
 * @returns Facts paired with an embedding, or a null embedding when the key is absent or the call failed.
 * @sideEffects Calls the Gemini embeddings API once per fact.
 */
export async function embedCampaignFacts(
	newFacts: readonly ParsedFact[],
	apiKey: string | undefined,
): Promise<EmbeddedFact[]> {
	if (newFacts.length === 0) {
		return [];
	}
	const embedder = apiKey ? createGeminiEmbedder(apiKey, RETRIEVAL_EMBED_DIMENSION) : undefined;
	return Promise.all(newFacts.map(async (fact) => {
		if (!embedder) {
			return { fact, embedding: null };
		}
		try {
			const vector = await embedder.embed(`${fact.what} ${fact.why}`);
			return { fact, embedding: Array.from(vector) };
		} catch (error) {
			// A missing embedding still leaves the fact retrievable via lexical BM25 search.
			console.warn("Fact embedding failed; storing fact without a vector.", error);
			return { fact, embedding: null };
		}
	}));
}

/**
 * Writes pre-embedded new facts and resolves superseded ones inside the caller's transaction.
 * @param transaction Active Prisma transaction client shared with the triggering message write.
 * @param campaignId Owning campaign identifier.
 * @param embeddedFacts New facts with embeddings already computed.
 * @param resolvedFactIds Previously recorded fact IDs the model marked no longer relevant.
 * @returns Promise resolved after every fact write completes.
 * @sideEffects Inserts CampaignFact rows and marks resolved facts with a resolvedAt timestamp; never deletes rows.
 */
export async function persistCampaignFacts(
	transaction: Prisma.TransactionClient,
	campaignId: string,
	embeddedFacts: readonly EmbeddedFact[],
	resolvedFactIds: readonly string[],
): Promise<void> {
	if (resolvedFactIds.length > 0) {
		await transaction.campaignFact.updateMany({
			where: { id: { in: [...resolvedFactIds] }, campaignId, resolvedAt: null },
			data: { resolvedAt: new Date() },
		});
	}
	for (const { fact, embedding } of embeddedFacts) {
		await transaction.campaignFact.create({
			data: {
				campaignId,
				what: fact.what,
				who: fact.who,
				whenLabel: fact.whenLabel,
				whereLabel: fact.whereLabel,
				why: fact.why,
				permanent: fact.permanent,
				embedding: embedding ?? undefined,
			},
		});
	}
}
