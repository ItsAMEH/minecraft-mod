// src/lib/narrative/director/narrative-director.ts
/** Stage 5 assumption: session statistics are stored in worldState, retrieval timestamps use milliseconds (ms), and one player input is committed per call. */

import { z } from "zod";
import {
	refereeResponseSchema,
	storytellerResponseSchema,
} from "@/lib/narrative/domain/schemas";
import {
	ContextBudgetExceededError,
	serializePinnedFact,
	type LedgerEntry,
	type SnapshotLedgerEntry,
	type SnapshotPinnedFact,
	type StatChange,
	type TurnPayload,
} from "@/lib/narrative/domain/types";
import type { EventRegistry } from "@/lib/narrative/events/registry";
import type { LlmClient } from "@/lib/narrative/llm/client";
import type { ContinuityLedger } from "@/lib/narrative/ledger/continuity-ledger";
import type { PackContextArgs, PackedContext } from "@/lib/narrative/ledger/context-packer";
import type { NarrativeRepository } from "@/lib/narrative/persistence/repository";
import { Bm25Index } from "@/lib/narrative/retrieval/bm25-index";
import {
	DEFAULT_EMBEDDING_CACHE_MAX_ENTRIES,
	EmbeddingCache,
} from "@/lib/narrative/retrieval/embedding-cache";
import {
	DEFAULT_EMBEDDING_CONCURRENCY,
	mapWithConcurrency,
} from "@/lib/narrative/retrieval/map-with-concurrency";
import type { TokenCounter } from "@/lib/narrative/retrieval/tokenizer";
import type { Embedder } from "@/lib/narrative/retrieval/vector-index";
import { InMemoryVectorIndex } from "@/lib/narrative/retrieval/vector-index";
import { reciprocalRankFusion } from "@/lib/narrative/retrieval/rrf";
import type { RetrievedDoc, ScoredDoc, TurnQuery } from "@/lib/narrative/retrieval/query";
import { toSearchString } from "@/lib/narrative/retrieval/query";
import type { Reranker } from "@/lib/narrative/retrieval/reranker";
import type { TensionConfig } from "@/lib/narrative/tension/config";
import type { TensionTracker } from "@/lib/narrative/tension/tracker";
import type {
	DynamicEventEvaluationContext,
	DynamicEventPreview,
	NarrativeContext,
	NarrativeSessionState,
	PlayerInput,
	ResolvedStatChange,
	TurnResult,
} from "@/lib/narrative/director/contracts";
import type { PromptRouter, RoutedPrompt } from "@/lib/narrative/director/prompt-router";
import type { StatRuleSet } from "@/lib/narrative/director/stat-rules";
import { NarrativeTransaction } from "@/lib/narrative/director/transaction";
import { completeWithSchemaRetry } from "@/lib/narrative/director/validated-completion";
import { realizeEventText } from "@/lib/narrative/director/event-realization";
import type { DynamicEvent } from "@/lib/narrative/events/registry";
import { DEFAULT_PACING_CONFIG, type PacingConfig } from "@/lib/narrative/pacing/config";
import { inferBeat, type BeatFactSignal, type BeatInference } from "@/lib/narrative/pacing/beat";
import { decideEventDelivery } from "@/lib/narrative/pacing/delivery";
import {
	advancePacing,
	parsePacingState,
	type PacingState,
} from "@/lib/narrative/pacing/state";

/** Maximum evidence documents considered before context-budget packing. */
export const DIRECTOR_RETRIEVAL_CANDIDATE_LIMIT = 50;
/** Number of complete model calls allowed for one response, including one retry. */
export const DIRECTOR_MODEL_ATTEMPT_LIMIT = 2;
/** Vector retrieval components grouped as one injected dependency. */
export interface DirectorVectorSearch {
	createIndex: () => InMemoryVectorIndex;
	embedder?: Embedder;
}

/** Validated runtime values needed by the director. */
export interface NarrativeDirectorConfig {
	maxContextTokens: number;
	reservedOutputTokens: number;
	tension: TensionConfig;
	tokenCounter: TokenCounter;
	embeddingCacheMaxEntries?: number;
	embeddingConcurrency?: number;
	pacing?: PacingConfig;
}

/** Dependencies for deterministic narrative orchestration. */
export interface NarrativeDirectorDependencies {
	promptRouter: PromptRouter;
	ledger: ContinuityLedger;
	tracker: TensionTracker;
	eventRegistry: EventRegistry;
	createBm25: () => Bm25Index;
	vector: DirectorVectorSearch;
	embeddingCache?: EmbeddingCache;
	reranker: Reranker;
	packer: (args: PackContextArgs) => PackedContext;
	llm: LlmClient;
	repository: NarrativeRepository;
	clock: () => number;
	rng: () => number;
	config: NarrativeDirectorConfig;
	statRules: StatRuleSet;
}

type RefereeResponse = z.infer<typeof refereeResponseSchema>;
type StorytellerResponse = z.infer<typeof storytellerResponseSchema>;
type ParsedResponse =
	| { kind: "referee"; data: RefereeResponse }
	| { kind: "storyteller"; data: StorytellerResponse };

interface TurnOutcome {
	narrativeText: string;
	newPinnedFacts: RefereeResponse["newPinnedFacts"] | StorytellerResponse["newPinnedFacts"];
	resolvedFactIds: string[];
	actionValid: boolean;
	statProposals: Record<string, StatChange>;
	worldStateChanges: Record<string, unknown>;
}

interface PacingTurnSignals {
	activeFactIds: string[];
	newFacts: BeatFactSignal[];
	resolvedFacts: BeatFactSignal[];
	unknownResolvedFactIds: string[];
	signalsAvailable: boolean;
	actionRejected: boolean;
}

interface PacingDecisionResult {
	beat: BeatInference | null;
	event: DynamicEvent | null;
	action: "DELIVER" | "DEFER" | "NONE";
	nextPacing: PacingState;
	reasons: string[];
}

function isDynamicEventPreview(
	value: DynamicEvent | DynamicEventPreview | null,
): value is DynamicEventPreview {
	return value !== null && "pacing" in value && "action" in value;
}

/**
 * Coordinates one RAG-backed narrative turn and commits all mutations under one expected ledger version.
 */
export class NarrativeDirector {
	readonly #promptRouter: PromptRouter;
	readonly #ledger: ContinuityLedger;
	readonly #tracker: TensionTracker;
	readonly #eventRegistry: EventRegistry;
	readonly #createBm25: () => Bm25Index;
	readonly #vector: DirectorVectorSearch;
	readonly #embeddingCache: EmbeddingCache;
	readonly #reranker: Reranker;
	readonly #packer: (args: PackContextArgs) => PackedContext;
	readonly #llm: LlmClient;
	readonly #repository: NarrativeRepository;
	readonly #clock: () => number;
	readonly #rng: () => number;
	readonly #config: NarrativeDirectorConfig;
	readonly #statRules: StatRuleSet;
	readonly #pacingConfig: PacingConfig;
	readonly #systemPromptTokens: number;

	/**
	 * Creates a director with all model, state, retrieval, policy, and time dependencies injected.
	 * @param dependencies Complete director dependency set.
	 */
	constructor(dependencies: NarrativeDirectorDependencies) {
		this.#promptRouter = dependencies.promptRouter;
		this.#ledger = dependencies.ledger;
		this.#tracker = dependencies.tracker;
		this.#eventRegistry = dependencies.eventRegistry;
		this.#createBm25 = dependencies.createBm25;
		this.#vector = dependencies.vector;
		const embedder = dependencies.vector.embedder;
		this.#embeddingCache = dependencies.embeddingCache ?? new EmbeddingCache(
			embedder?.modelId ?? `embedding-dim-${embedder?.dim ?? 0}`,
			dependencies.config.embeddingCacheMaxEntries ?? DEFAULT_EMBEDDING_CACHE_MAX_ENTRIES,
		);
		this.#reranker = dependencies.reranker;
		this.#packer = dependencies.packer;
		this.#llm = dependencies.llm;
		this.#repository = dependencies.repository;
		this.#clock = dependencies.clock;
		this.#rng = dependencies.rng;
		this.#config = dependencies.config;
		this.#pacingConfig = dependencies.config.pacing ?? DEFAULT_PACING_CONFIG;
		this.#statRules = dependencies.statRules;
		const refereePromptTokens = this.#config.tokenCounter.count(
			this.#promptRouter.route("SELECTION_CHOICE").systemPrompt,
		);
		const storytellerPromptTokens = this.#config.tokenCounter.count(
			this.#promptRouter.route("WRITTEN_NARRATIVE").systemPrompt,
		);
		this.#systemPromptTokens = Math.max(refereePromptTokens, storytellerPromptTokens);
	}

	/**
	 * Processes one player turn through retrieval, schema validation, game-rule validation, and versioned commit.
	 * @param input Validated player request.
	 * @param context Scene tension and retrieval metadata.
	 * @returns Narrative response and committed state version, or a model-rejection result with unchanged state.
	 * @throws StaleStateError when another turn commits from the same earlier version.
	 */
	async processTurn(input: PlayerInput, context: NarrativeContext): Promise<TurnResult> {
		// 1. Capture the observed version and immutable state before doing retrieval, packing, or model I/O.
		const beginVersion = this.#ledger.version();
		const snapshot = await this.#ledger.snapshot();
		const session = await this.#repository.loadSession(input.sessionId);
		if (!session) {
			throw new Error("Narrative session was not found");
		}

		// 2. Build the query; retrieve lexical and vector evidence, fuse ranks, then rerank before packing.
		const query = this.#buildQuery(input, context);
		const documentMap = this.#buildDocuments(snapshot.facts, snapshot.history, input, context);
		const searchText = toSearchString(query);
		const bm25 = this.#createBm25();
		for (const document of documentMap.values()) {
			bm25.add(document);
		}
		const lexicalResults = bm25.search(searchText, DIRECTOR_RETRIEVAL_CANDIDATE_LIMIT);
		const retrievalWarnings: string[] = [];
		let vectorResults: ScoredDoc[] = [];
		const embedder = this.#vector.embedder;
		if (embedder) {
			const vectorIndex = this.#vector.createIndex();
			const documentEntries = [...documentMap.entries()];
			const documentEmbeddings = await mapWithConcurrency(
				documentEntries,
				this.#config.embeddingConcurrency ?? DEFAULT_EMBEDDING_CONCURRENCY,
				async ([id, document]) => {
					try {
						const embedding = await this.#embeddingCache.getOrCompute(
							document.text,
							(text) => embedder.embed(text),
						);
						return { id, embedding, failed: false };
					} catch {
						return { id, embedding: null, failed: true };
					}
				},
			);
			for (const result of documentEmbeddings) {
				if (result.failed) {
					retrievalWarnings.push("A document embedding failed; lexical retrieval was used for that document.");
				} else if (result.embedding) {
					vectorIndex.add(result.id, result.embedding);
				}
			}
			try {
				const queryEmbedding = await this.#embeddingCache.getOrCompute(
					searchText,
					(text) => embedder.embed(text),
				);
				vectorResults = vectorIndex
					.search(queryEmbedding, DIRECTOR_RETRIEVAL_CANDIDATE_LIMIT)
					.filter((result) => result.score > 0)
					.flatMap((result) => {
						const document = documentMap.get(result.id);
						return document ? [{ docId: result.id, doc: document, score: result.score }] : [];
					});
			} catch {
				retrievalWarnings.push("The query embedding failed; lexical-only retrieval was used.");
			}
		}
		const fusedResults = reciprocalRankFusion([lexicalResults, vectorResults]);
		const rerankedResults = await this.#reranker.rerank(query, fusedResults);

		// 3. Pack whole records; reserve tokens for the raw input appended in step 4.
		const rawInputTokens = this.#config.tokenCounter.count(input.rawText);
		const packMaxTokens = this.#config.maxContextTokens - rawInputTokens;
		if (!Number.isFinite(rawInputTokens) || rawInputTokens < 0 || packMaxTokens < 0) {
			throw new ContextBudgetExceededError(
				"Current input alone exceeds the configured narrative context budget",
			);
		}
		const coreFacts = snapshot.facts.map((fact) => ({ ...fact, who: [...fact.who] }));
		const history = snapshot.history.map((entry) => ({
			...entry,
			involvedEntities: [...entry.involvedEntities],
			sourceFactIds: [...entry.sourceFactIds],
		}));
		const buffer = snapshot.buffer.map((payload) => ({ ...payload }));
		const packed = this.#packer({
			coreFacts,
			candidates: rerankedResults.map((result) => result.doc),
			history,
			buffer,
			maxTokenEstimate: packMaxTokens,
			reservedOutputTokens: this.#config.reservedOutputTokens,
			systemPromptTokens: this.#systemPromptTokens,
			currentInput: "",
			counter: this.#config.tokenCounter,
		});

		// 4. Route to the response contract and append the current player text after packed history.
		const prompt = this.#promptRouter.route(input.type);
		const userMessage = `${packed.text}\n${input.rawText}`;

		// 5. Complete the request without holding the ledger mutex or a database transaction.
		const modelOutput = await this.#completeWithOneRetry(prompt, userMessage);
		if (!modelOutput.success) {
			return this.#rejectedResult(
				input.sessionId,
				modelOutput.raw,
				[modelOutput.reason],
				beginVersion,
			);
		}

		// 6. JSON and Zod validation occurred in the bounded retry helper; model faults return a rejected result.
		const outcome: TurnOutcome = modelOutput.response.kind === "referee"
			? {
				narrativeText: modelOutput.response.data.consequence,
				newPinnedFacts: modelOutput.response.data.newPinnedFacts,
				resolvedFactIds: modelOutput.response.data.resolvedFactIds,
				actionValid: modelOutput.response.data.actionValid,
				statProposals: modelOutput.response.data.statChanges,
				worldStateChanges: {},
			}
			: {
				narrativeText: modelOutput.response.data.narrativeText,
				newPinnedFacts: modelOutput.response.data.newPinnedFacts,
				resolvedFactIds: modelOutput.response.data.resolvedFactIds,
				actionValid: true,
				statProposals: {},
				worldStateChanges: modelOutput.response.data.worldStateChanges,
			};
		const isRefereeResponse = modelOutput.response.kind === "referee";
		const refereeRejectedAction = isRefereeResponse && !outcome.actionValid;
		const newPinnedFacts = refereeRejectedAction ? [] : outcome.newPinnedFacts;
		const resolvedFactIds = refereeRejectedAction ? [] : outcome.resolvedFactIds;

		// 7. Apply server-owned stat rules; rejected proposals are returned with reasons, never silently ignored.
		const statResolution = isRefereeResponse && !refereeRejectedAction
			? this.#resolveStatChanges(outcome.statProposals, session.worldState, true)
			: { changes: [] as ResolvedStatChange[], values: {}, reasons: [] as string[] };
		const rejectionReason = refereeRejectedAction
			? [`Referee rejected the action: ${outcome.narrativeText}`]
			: [];

		// 8. Infer beat and gate an event using a cloned tracker so stale commits cannot consume cooldowns.
		const pacingState = parsePacingState(session.pacing);
		const currentFactsById = new Map(snapshot.facts.map((fact) => [fact.id, fact]));
		const resolvedFacts = resolvedFactIds.flatMap((id) => {
			const fact = currentFactsById.get(id);
			return fact ? [{ id, priorityWeight: fact.priorityWeight, isPermanent: fact.permanent }] : [];
		});
		const knownResolvedFactIds = new Set(resolvedFacts.map((fact) => fact.id));
		const pacingDecision = await this.#decidePacingEvent(input, context, session, pacingState, {
			activeFactIds: [
				...snapshot.facts
					.filter((fact) => !resolvedFactIds.includes(fact.id))
					.map((fact) => fact.id),
				...newPinnedFacts.map((fact) => fact.id),
			],
			newFacts: newPinnedFacts.map((fact) => ({
				id: fact.id,
				priorityWeight: fact.priorityWeight,
				isPermanent: fact.permanent,
			})),
			resolvedFacts,
			unknownResolvedFactIds: resolvedFactIds.filter((id) => !knownResolvedFactIds.has(id)),
			signalsAvailable: true,
			actionRejected: refereeRejectedAction,
		});
		const triggeredEvent = pacingDecision.event;
		const nextPacingState = pacingDecision.nextPacing;
		let eventText = triggeredEvent?.promptFragment ?? null;
		if (triggeredEvent && this.#pacingConfig.realizeEventsWithModel) {
			eventText = await realizeEventText(this.#llm, {
				narrativeText: outcome.narrativeText,
				event: triggeredEvent,
				location: context.location,
				entities: query.entities,
				phase: nextPacingState.phase,
			}) ?? triggeredEvent.promptFragment;
		}
		const completedNarrative = eventText === null
			? outcome.narrativeText
			: `${outcome.narrativeText}\n\n${eventText}`;

		// 9. Stage every database and ledger mutation; commit performs the DB CAS then one in-memory batch.
		const playerTurn: TurnPayload = {
			role: "player",
			content: input.rawText,
			tick: input.tick,
			tokenEstimate: rawInputTokens,
		};
		const directorTurn: TurnPayload = {
			role: "director",
			content: completedNarrative,
			tick: input.tick,
			tokenEstimate: this.#config.tokenCounter.count(completedNarrative),
		};
		const ledgerEntry: LedgerEntry = {
			timestampTick: input.tick,
			summary: this.#oneSentence(completedNarrative),
			involvedEntities: [...new Set(query.entities)],
			sourceFactIds: newPinnedFacts.map((fact) => fact.id),
			confidence: refereeRejectedAction ? 0.5 : 0.9,
		};
		const turnResult: TurnResult = {
			sessionId: input.sessionId,
			narrativeText: completedNarrative,
			status: refereeRejectedAction ? "ACTION_REJECTED" : "OK",
			refereeRejected: refereeRejectedAction,
			rejectionReason,
			statWarnings: statResolution.reasons,
			statChanges: statResolution.values,
			worldStateChanges: outcome.worldStateChanges,
			triggeredEvent,
			ledgerVersion: beginVersion + 1,
			createdAtMs: this.#clock(),
			retrievalWarnings,
			...(this.#pacingConfig.enabled && pacingDecision.beat
				? {
					pacing: {
						phase: nextPacingState.phase,
						beat: pacingDecision.beat.beat,
						permission: pacingDecision.beat.permission,
						reasons: pacingDecision.reasons,
						eventAction: pacingDecision.action,
					},
				}
				: {}),
		};
		const transaction = new NarrativeTransaction({
			sessionId: input.sessionId,
			beginVersion,
			ledger: this.#ledger,
			repository: this.#repository,
			batch: {
				factsToPin: newPinnedFacts,
				resolvedFactIds,
				ledgerEntries: [ledgerEntry],
				turns: [playerTurn, directorTurn],
			},
			persist: async (writer) => {
				await writer.resolveFacts(input.sessionId, resolvedFactIds);
				await writer.pinFacts(input.sessionId, newPinnedFacts);
				await writer.addLedgerEntry(input.sessionId, ledgerEntry);
				await writer.appendTurns(input.sessionId, [playerTurn, directorTurn]);
				await writer.applyStatChanges(input.sessionId, statResolution.changes);
				await writer.saveTurnResult(input.sessionId, turnResult);
				if (this.#pacingConfig.enabled) {
					await writer.savePacingState(input.sessionId, nextPacingState);
				}
				if (triggeredEvent) {
					const resolvedAtSeconds = input.tick * context.tickSeconds;
					const readyAtSeconds = resolvedAtSeconds + triggeredEvent.cooldownSeconds;
					await writer.saveEventCooldown(input.sessionId, triggeredEvent, readyAtSeconds);
					const globalReadyAtSeconds =
						resolvedAtSeconds + this.#config.tension.refractoryBaseSeconds * triggeredEvent.baseIntensity;
					await writer.saveGlobalEventCooldown(input.sessionId, globalReadyAtSeconds);
				}
			},
			afterCommit: [() => {
				this.#tracker.updateTension(context.rawTension, input.tick, context.tickSeconds);
				if (triggeredEvent) {
					this.#tracker.recordTriggeredEvent(triggeredEvent, input.tick, context.tickSeconds);
				}
			}],
		});
		const committedVersion = await this.#ledger.commit(transaction);

		// 10. Return the completed result with the version assigned by the successful atomic commit.
		return { ...turnResult, ledgerVersion: committedVersion };
	}

	/**
	 * Previews pacing and event delivery for an external narration caller without changing persistent or tracker state.
	 * @param input Validated player turn identifying the session and tick.
	 * @param context Scene tension and tag metadata.
	 * @param evaluationContext Optional campaign level, active facts, and current-turn signals.
	 * @returns The event decision and next pacing state for atomic caller commit.
	 */
	async previewDynamicEvent(
		input: PlayerInput,
		context: NarrativeContext,
		evaluationContext: DynamicEventEvaluationContext = {},
	): Promise<DynamicEventPreview> {
		const beginVersion = this.#ledger.version();
		const session = await this.#repository.loadSession(input.sessionId);
		if (!session) {
			throw new Error("Narrative session was not found");
		}
		const turnSignals = evaluationContext.turnSignals;
		const newFacts = (turnSignals?.newFactWeights ?? []).map((priorityWeight, index) => ({
			id: `EXTERNAL_NEW_${index}`,
			priorityWeight,
		}));
		const resolvedFacts = (turnSignals?.resolvedFactWeights ?? []).map((priorityWeight, index) => ({
			id: `EXTERNAL_RESOLVED_${index}`,
			priorityWeight,
		}));
		const pacing = parsePacingState(session.pacing);
		const result = await this.#decidePacingEvent(
			input,
			context,
			{
				...session,
				level: evaluationContext.level ?? session.level,
			},
			pacing,
			{
				activeFactIds: [...new Set(evaluationContext.activeFactIds ?? [])],
				newFacts,
				resolvedFacts,
				unknownResolvedFactIds: [],
				signalsAvailable: turnSignals !== undefined,
				actionRejected: turnSignals?.actionRejected === true,
			},
		);
		return {
			event: result.event,
			pacing: result.nextPacing,
			action: result.action,
			ledgerVersion: beginVersion,
		};
	}

	/**
	 * Backward-compatible wrapper around the external event preview and commit flow.
	 * @param input Validated player turn identifying the session and tick.
	 * @param context Scene tension and tag metadata.
	 * @param evaluationContext Optional campaign level, active facts, and current-turn signals.
	 * @param options Set `commit: false` only for compatibility; prefer previewDynamicEvent and commitDynamicEventEvaluation.
	 * @returns The event selected for the turn, or null.
	 * @deprecated Use previewDynamicEvent followed by commitDynamicEventEvaluation.
	 */
	async evaluateDynamicEvent(
		input: PlayerInput,
		context: NarrativeContext,
		evaluationContext: DynamicEventEvaluationContext = {},
		options: { commit?: boolean } = {},
	): Promise<DynamicEvent | null> {
		const preview = await this.previewDynamicEvent(input, context, evaluationContext);
		if (options.commit !== false) {
			await this.commitDynamicEventEvaluation(input, context, preview);
		}
		return preview.event;
	}

	/**
	 * Commits a previewed pacing decision and its event cooldowns after the external caller accepts its turn.
	 * Passing a bare event or null remains supported for legacy callers.
	 * @param input Validated player turn identifying the session and tick.
	 * @param context The same scene context used to preview the event.
	 * @param eventOrPreview Event or preview returned by the evaluation methods.
	 * @throws StaleStateError when another turn commits from the same earlier version.
	 */
	async commitDynamicEventEvaluation(
		input: PlayerInput,
		context: NarrativeContext,
		eventOrPreview: DynamicEvent | DynamicEventPreview | null,
	): Promise<void> {
		const preview = isDynamicEventPreview(eventOrPreview) ? eventOrPreview : null;
		const event: DynamicEvent | null = isDynamicEventPreview(eventOrPreview)
			? eventOrPreview.event
			: eventOrPreview;
		if (!preview && !event) {
			this.#tracker.updateTension(context.rawTension, input.tick, context.tickSeconds);
			return;
		}
		if (preview && !this.#pacingConfig.enabled && !event) {
			this.#tracker.updateTension(context.rawTension, input.tick, context.tickSeconds);
			return;
		}

		const beginVersion = preview?.ledgerVersion ?? this.#ledger.version();
		const transaction = new NarrativeTransaction({
			sessionId: input.sessionId,
			beginVersion,
			ledger: this.#ledger,
			repository: this.#repository,
			batch: { factsToPin: [], resolvedFactIds: [], ledgerEntries: [], turns: [] },
			persist: async (writer) => {
				if (preview && this.#pacingConfig.enabled) {
					await writer.savePacingState(input.sessionId, preview.pacing);
				}
				if (event) {
					const resolvedAtSeconds = input.tick * context.tickSeconds;
					await writer.saveEventCooldown(input.sessionId, event, resolvedAtSeconds + event.cooldownSeconds);
					await writer.saveGlobalEventCooldown(
						input.sessionId,
						resolvedAtSeconds + this.#config.tension.refractoryBaseSeconds * event.baseIntensity,
					);
				}
			},
			afterCommit: [() => {
				this.#tracker.updateTension(context.rawTension, input.tick, context.tickSeconds);
				if (event) {
					this.#tracker.recordTriggeredEvent(event, input.tick, context.tickSeconds);
				}
			}],
		});
		await this.#ledger.commit(transaction);
	}

	/** Shares beat inference, event gating, and pacing advancement across internal and external callers. */
	async #decidePacingEvent(
		input: PlayerInput,
		context: NarrativeContext,
		session: NarrativeSessionState,
		pacingState: PacingState,
		signals: PacingTurnSignals,
	): Promise<PacingDecisionResult> {
		const tracker = this.#tracker.clone();
		tracker.updateTension(context.rawTension, input.tick, context.tickSeconds);
		if (signals.actionRejected) {
			return {
				beat: null,
				event: null,
				action: "NONE",
				nextPacing: pacingState,
				reasons: ["Turn signals indicate that the action was rejected; pacing was left unchanged."],
			};
		}

		const eligibleEvents = await this.#eventRegistry.eligible(
			session.level,
			context.tags,
			signals.activeFactIds,
		);
		if (!this.#pacingConfig.enabled) {
			const event = tracker.maybeTrigger(
				input.tick,
				session.notoriety,
				session.level,
				eligibleEvents,
				this.#rng,
				{ tags: context.tags, activeFactIds: signals.activeFactIds },
			);
			return {
				beat: null,
				event,
				action: event ? "DELIVER" : "NONE",
				nextPacing: pacingState,
				reasons: [],
			};
		}

		const beat = inferBeat({
			tags: context.tags,
			location: context.location,
			entities: [...new Set(context.entities)],
			timePhase: context.timePhase,
			inputType: input.type,
			newFacts: signals.newFacts,
			resolvedFacts: signals.resolvedFacts,
			unknownResolvedFactIds: signals.unknownResolvedFactIds,
			previous: {
				location: pacingState.lastLocation,
				recentBeats: pacingState.recentBeats,
				recentEntitySets: pacingState.recentEntitySets,
				lastProtectedTick: pacingState.lastPlotProtectedStoryTurn,
				storyTurn: pacingState.storyTurn + 1,
				lastEstablishingStoryTurn: pacingState.lastEstablishingStoryTurn,
				lastEstablishingBeat: pacingState.lastEstablishingBeat,
			},
			tracker: { tension: tracker.tension, lowTension: tracker.lowTension },
			signalsAvailable: signals.signalsAvailable,
		}, this.#pacingConfig);
		const decision = decideEventDelivery({
			state: pacingState,
			beat,
			tracker,
			eligibleEvents,
			nowTick: input.tick,
			notoriety: session.notoriety,
			level: session.level,
			predicateContext: { tags: context.tags, activeFactIds: signals.activeFactIds },
			rng: this.#rng,
		}, this.#pacingConfig);
		const nextPacing = {
			...advancePacing(pacingState, {
				beat,
				tension: tracker.tension,
				lowTension: tracker.lowTension,
				deliveredEvent: decision.event
					? {
						id: decision.event.id,
						category: decision.event.category,
						intensity: decision.event.baseIntensity,
					}
					: null,
				resolvedPlotThisTurn: signals.resolvedFacts.some(
					(fact) => fact.priorityWeight >= this.#pacingConfig.plotFactWeightMin,
				),
				location: context.location,
				entities: [...new Set(context.entities)],
			}, this.#pacingConfig),
			pending: decision.nextPending,
		};
		const priorRelaxationTurns = pacingState.storyTurn - pacingState.phaseSinceStoryTurn;
		const nextRelaxationTurns = nextPacing.storyTurn - nextPacing.phaseSinceStoryTurn;
		if (
			pacingState.phase === "RELAXATION" &&
			nextPacing.phase === "RELAXATION" &&
			priorRelaxationTurns <= 30 &&
			nextRelaxationTurns > 30
		) {
			console.warn("Narrative pacing remained in RELAXATION for more than 30 story turns.", {
				sessionId: input.sessionId,
				storyTurn: nextPacing.storyTurn,
				turnsInRelaxation: nextRelaxationTurns,
				beat: beat.beat,
				permission: beat.permission,
			});
		}
		const reasons = [...beat.reasons];
		if (decision.action === "DEFER") {
			reasons.push("An eligible event was deferred until the beat permits delivery.");
		}
		return {
			beat,
			event: decision.event,
			action: decision.action,
			nextPacing,
			reasons,
		};
	}

	/** Builds the current structured retrieval query from input and scene context. */
	#buildQuery(input: PlayerInput, context: NarrativeContext): TurnQuery {
		return {
			actionText: input.rawText,
			entities: [...new Set(context.entities)],
			location: context.location,
			timePhase: context.timePhase,
			intent: input.type,
		};
	}

	/** Builds session-local fact and ledger documents with millisecond retrieval timestamps. */
	#buildDocuments(
		facts: readonly SnapshotPinnedFact[],
		history: readonly SnapshotLedgerEntry[],
		input: PlayerInput,
		context: NarrativeContext,
	): Map<string, RetrievedDoc> {
		const nowMs = this.#clock();
		const documents = new Map<string, RetrievedDoc>();
		for (const fact of facts) {
			const factTickMs = nowMs - Math.max(0, input.tick - fact.createdTick) * context.tickSeconds * 1000;
			documents.set(fact.id, {
				id: fact.id,
				kind: "FACT",
				text: serializePinnedFact({ ...fact, who: [...fact.who] }),
				baseWeight: fact.priorityWeight,
				tick: factTickMs,
				entities: [...fact.who],
			});
		}
		history.forEach((entry, index) => {
			const id = `LEDGER_${entry.timestampTick}_${index}`;
			const entryTickMs = nowMs - Math.max(0, input.tick - entry.timestampTick) * context.tickSeconds * 1000;
			documents.set(id, {
				id,
				kind: "LEDGER",
				text: entry.summary,
				baseWeight: entry.confidence * 100,
				tick: entryTickMs,
				entities: [...entry.involvedEntities],
			});
		});
		return documents;
	}

	/** Parses JSON and validates it against the selected route, retrying exactly once. */
	async #completeWithOneRetry(
		prompt: RoutedPrompt,
		userMessage: string,
	): Promise<{ success: true; response: ParsedResponse } | { success: false; raw: string; reason: string }> {
		if (prompt.kind === "referee") {
			const completion = await completeWithSchemaRetry(
				this.#llm,
				prompt.systemPrompt,
				userMessage,
				refereeResponseSchema,
				DIRECTOR_MODEL_ATTEMPT_LIMIT,
			);
			return completion.success
				? { success: true, response: { kind: "referee", data: completion.data } }
				: completion;
		}
		const completion = await completeWithSchemaRetry(
			this.#llm,
			prompt.systemPrompt,
			userMessage,
			storytellerResponseSchema,
			DIRECTOR_MODEL_ATTEMPT_LIMIT,
		);
		return completion.success
			? { success: true, response: { kind: "storyteller", data: completion.data } }
			: completion;
	}

	/** Validates model stat proposals against server-owned rules and computes bounded values. */
	#resolveStatChanges(
		proposals: Record<string, StatChange>,
		worldState: Record<string, unknown>,
		actionValid: boolean,
	): { changes: ResolvedStatChange[]; values: Record<string, number>; reasons: string[] } {
		const changes: ResolvedStatChange[] = [];
		const values: Record<string, number> = {};
		const reasons: string[] = [];
		for (const [key, proposal] of Object.entries(proposals)) {
			if (key !== proposal.stat) {
				reasons.push(`Rejected stat change ${key}: record key does not match stat ${proposal.stat}`);
				continue;
			}
			const rule = this.#statRules.get(proposal.stat);
			if (!rule) {
				reasons.push(`Rejected unknown stat ${proposal.stat}`);
				continue;
			}
			if (rule.locked) {
				reasons.push(`Rejected locked stat ${proposal.stat}`);
				continue;
			}
			if (!actionValid) {
				reasons.push(`Rejected ${proposal.stat}: referee marked the action invalid`);
				continue;
			}
			const proposalMinimum = Math.max(rule.min, proposal.min);
			const proposalMaximum = Math.min(rule.max, proposal.max);
			if (proposalMinimum > proposalMaximum) {
				reasons.push(`Rejected ${proposal.stat}: proposed bounds conflict with server rules`);
				continue;
			}
			const storedValue = worldState[proposal.stat];
			const currentValue =
				typeof storedValue === "number" && Number.isFinite(storedValue)
					? storedValue
					: rule.min;
			const proposedValue =
				proposal.op === "NONE"
					? currentValue
					: proposal.op === "ADD"
						? currentValue + proposal.value
						: proposal.op === "SET"
							? proposal.value
							: Math.min(proposal.max, Math.max(proposal.min, currentValue));
			if (!Number.isFinite(proposedValue)) {
				reasons.push(`Rejected ${proposal.stat}: computed value was not finite`);
				continue;
			}
			const boundedValue = Math.min(proposalMaximum, Math.max(proposalMinimum, proposedValue));
			if (rule.integer && !Number.isInteger(boundedValue)) {
				reasons.push(`Rejected ${proposal.stat}: server rules require an integer value`);
				continue;
			}
			if (proposal.op !== "NONE") {
				changes.push({ stat: proposal.stat, change: proposal, value: boundedValue });
				values[proposal.stat] = boundedValue;
			}
		}
		return { changes, values, reasons };
	}

	/** Builds a one-sentence summary for the continuity ledger. */
	#oneSentence(text: string): string {
		const firstSentence = text.match(/^[\s\S]*?[.!?](?:\s|$)/u)?.[0]?.trim();
		const summary = firstSentence ?? text.trim();
		return summary.length <= 240 ? summary : `${summary.slice(0, 237)}...`;
	}

	/** Returns a model-rejection result without mutating the ledger. */
	#rejectedResult(
		sessionId: string,
		raw: string,
		rejectionReason: string[],
		ledgerVersion: number,
	): TurnResult {
		return {
			sessionId,
			narrativeText: raw,
			status: "MODEL_FAILED",
			refereeRejected: true,
			rejectionReason,
			statWarnings: [],
			statChanges: {},
			worldStateChanges: {},
			triggeredEvent: null,
			ledgerVersion,
			createdAtMs: this.#clock(),
		};
	}

}