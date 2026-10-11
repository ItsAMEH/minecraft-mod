import 'server-only';
// src/lib/narrative/server/container.ts
/** Stage 5 assumption: each cached director owns one session ledger; Gemini embeddings and BM25 are always fused together. */

import { randomInt } from "node:crypto";
import { DEFAULT_HISTORY_CAPACITY, DEFAULT_BUFFER_CAPACITY, ContinuityLedger } from "@/lib/narrative/ledger/continuity-ledger";
import { packContext } from "@/lib/narrative/ledger/context-packer";
import { loadNarrativeEnv, type NarrativeEnv } from "@/lib/narrative/env";
import { EventRegistry } from "@/lib/narrative/events/registry";
import { DEFAULT_NARRATIVE_EVENTS } from "@/lib/narrative/events/catalog";
import { Bm25Index } from "@/lib/narrative/retrieval/bm25-index";
import {
	DEFAULT_EMBEDDING_CACHE_MAX_ENTRIES,
	EmbeddingCache,
} from "@/lib/narrative/retrieval/embedding-cache";
import {
	createGeminiEmbedder,
	createLlmProvider,
	GEMINI_EMBEDDING_MODEL,
} from "@/lib/narrative/llm/provider";
import { GptTokenizerCounter } from "@/lib/narrative/retrieval/tokenizer";
import { InMemoryVectorIndex } from "@/lib/narrative/retrieval/vector-index";
import { HeuristicReranker } from "@/lib/narrative/retrieval/reranker";
import { DEFAULT_TENSION_CONFIG } from "@/lib/narrative/tension/config";
import { TensionTracker } from "@/lib/narrative/tension/tracker";
import { DefaultPromptRouter } from "@/lib/narrative/director/prompt-router";
import { MapStatRuleSet } from "@/lib/narrative/director/stat-rules";
import { NarrativeDirector } from "@/lib/narrative/director/narrative-director";
import { PrismaNarrativeRepository } from "@/lib/narrative/persistence/prisma-repository";

/** Denominator for converting a cryptographic integer sample into an RNG value in [0, 1). */
const RANDOM_INTEGER_RANGE = 1_000_000;
/** Semantic Gemini embedding dimension. */
const DEFAULT_VECTOR_DIMENSION = 128;
/** Stable fallback bound for server-owned level changes. */
const MAX_CHARACTER_LEVEL = 20;
/** Stable fallback bound for notoriety changes. */
const MAX_NOTORIETY = 100;

const repository = new PrismaNarrativeRepository();
const tokenCounter = new GptTokenizerCounter();
const embeddingCache = new EmbeddingCache(
	GEMINI_EMBEDDING_MODEL,
	DEFAULT_EMBEDDING_CACHE_MAX_ENTRIES,
);
const directorPromises = new Map<string, Promise<NarrativeDirector>>();
let sharedLlmClient: ReturnType<typeof createLlmProvider> | undefined;
let sharedLlmConfiguration: string | undefined;

/**
 * Lazily returns the session-scoped director singleton used by route handlers.
 * @param sessionId Narrative session identifier.
 * @param source Optional environment source for tests.
 * @returns The initialized director for that session.
 * @throws Error when the session does not exist or required server environment is invalid.
 */
export function getDirector(
	sessionId: string,
	ownerId: string,
	source?: Record<string, string | undefined>,
): Promise<NarrativeDirector> {
	const cacheKey = `${ownerId}:${sessionId}`;
	const existing = directorPromises.get(cacheKey);
	if (existing) {
		return existing;
	}
	const directorPromise = createDirector(sessionId, ownerId, source);
	directorPromises.set(cacheKey, directorPromise);
	return directorPromise.catch((error: unknown) => {
		if (directorPromises.get(cacheKey) === directorPromise) {
			directorPromises.delete(cacheKey);
		}
		throw error;
	});
}

/** Builds and hydrates one session's dependencies on first request. */
async function createDirector(
	sessionId: string,
	ownerId: string,
	source?: Record<string, string | undefined>,
): Promise<NarrativeDirector> {
	const environment = loadNarrativeEnv(source);
	const session = await repository.loadSession(sessionId);
	if (!session || session.ownerId !== ownerId) {
		throw new Error("Narrative session was not found");
	}
	const [facts, history, turns, cooldowns] = await Promise.all([
		repository.loadFacts(sessionId),
		repository.loadLedger(sessionId),
		repository.loadTurns(sessionId),
		repository.loadEventCooldowns(sessionId),
	]);
	const clock = (): number => Date.now();
	const rng = (): number => randomInt(0, RANDOM_INTEGER_RANGE) / RANDOM_INTEGER_RANGE;
	const ledger = new ContinuityLedger({
		tokenCounter,
		historyCapacity: DEFAULT_HISTORY_CAPACITY,
		bufferCapacity: DEFAULT_BUFFER_CAPACITY,
		now: () => turns.at(-1)?.tick ?? 0,
	});
	await ledger.hydrate({
		version: session.ledgerVersion,
		facts: facts.map((fact) => Object.freeze({ ...fact, who: Object.freeze([...fact.who]) })),
		history: history
			.slice(-DEFAULT_HISTORY_CAPACITY)
			.map((entry) => Object.freeze({
				...entry,
				involvedEntities: Object.freeze([...entry.involvedEntities]),
				sourceFactIds: Object.freeze([...entry.sourceFactIds]),
			})),
		buffer: turns
			.slice(-DEFAULT_BUFFER_CAPACITY)
			.map((turn) => Object.freeze({ ...turn })),
	});

	const config = createDirectorConfig(environment);
	const vectorDim = DEFAULT_VECTOR_DIMENSION;
	const embedder = createGeminiEmbedder(environment.NARRATIVE_LLM_API_KEY, vectorDim);
	const tensionTracker = new TensionTracker(config.tension);
	tensionTracker.restoreGlobalCooldown(session.nextEventEligibleAtSeconds);
	for (const cooldown of cooldowns) {
		tensionTracker.restoreEventCooldown(cooldown.eventId, cooldown.readyAtSeconds);
	}
	const eventRegistry = new EventRegistry();
	for (const event of DEFAULT_NARRATIVE_EVENTS) {
		await eventRegistry.register(event);
	}
	return new NarrativeDirector({
		promptRouter: new DefaultPromptRouter(),
		ledger,
		tracker: tensionTracker,
		eventRegistry,
		createBm25: () => new Bm25Index(),
		vector: {
			createIndex: () => new InMemoryVectorIndex(vectorDim),
			embedder,
		},
		embeddingCache,
		reranker: new HeuristicReranker(clock),
		packer: packContext,
		llm: getSharedLlmClient(environment),
		repository,
		clock,
		rng,
		config,
		statRules: new MapStatRuleSet({
			level: { min: 1, max: MAX_CHARACTER_LEVEL, locked: false, integer: true },
			notoriety: { min: 0, max: MAX_NOTORIETY, locked: false, integer: true },
		}),
	});
}

/** Converts validated environment variables into runtime director configuration. */
function createDirectorConfig(environment: NarrativeEnv) {
	return {
		maxContextTokens: environment.NARRATIVE_MAX_CONTEXT_TOKENS,
		reservedOutputTokens: environment.NARRATIVE_RESERVED_OUTPUT_TOKENS,
		tokenCounter,
		embeddingCacheMaxEntries: DEFAULT_EMBEDDING_CACHE_MAX_ENTRIES,
		embeddingConcurrency: 8,
		tension: {
			...DEFAULT_TENSION_CONFIG,
			tMinSeconds: environment.NARRATIVE_TMIN_SECONDS,
			refractoryBaseSeconds: environment.NARRATIVE_REFRACTORY_BASE_SECONDS,
			lambdaBase: environment.NARRATIVE_LAMBDA_BASE,
			lambda0: environment.NARRATIVE_LAMBDA_0,
		},
	};
}

/** Returns the process-wide Gemini completion adapter; configuration never includes credential text in its cache key. */
function getSharedLlmClient(environment: NarrativeEnv): ReturnType<typeof createLlmProvider> {
	const configuration = [
		environment.NARRATIVE_LLM_MODEL,
		environment.NARRATIVE_LLM_FALLBACK_MODEL,
		String(environment.NARRATIVE_RESERVED_OUTPUT_TOKENS),
	].join("\u0000");
	if (sharedLlmClient && sharedLlmConfiguration !== configuration) {
		throw new Error("Gemini provider configuration changed; restart the server to apply it");
	}
	if (!sharedLlmClient) {
		sharedLlmClient = createLlmProvider({
			apiKey: environment.NARRATIVE_LLM_API_KEY,
			model: environment.NARRATIVE_LLM_MODEL,
			fallbackModel: environment.NARRATIVE_LLM_FALLBACK_MODEL,
			maxOutputTokens: environment.NARRATIVE_RESERVED_OUTPUT_TOKENS,
		});
		sharedLlmConfiguration = configuration;
	}
	return sharedLlmClient;
}