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
import type { TokenCounter } from "@/lib/narrative/retrieval/tokenizer";
import type { Embedder } from "@/lib/narrative/retrieval/vector-index";
import { InMemoryVectorIndex } from "@/lib/narrative/retrieval/vector-index";
import { reciprocalRankFusion } from "@/lib/narrative/retrieval/rrf";
import type { RetrievedDoc, ScoredDoc, TurnQuery } from "@/lib/narrative/retrieval/query";
import { toSearchString } from "@/lib/narrative/retrieval/query";
import type { Reranker } from "@/lib/narrative/retrieval/reranker";
import type { TensionConfig } from "@/lib/narrative/tension/config";
import type { TensionTracker } from "@/lib/narrative/tension/tracker";
import type { DynamicEventEvaluationContext, NarrativeContext, PlayerInput, ResolvedStatChange, TurnResult } from "@/lib/narrative/director/contracts";
import type { PromptRouter, RoutedPrompt } from "@/lib/narrative/director/prompt-router";
import type { StatRuleSet } from "@/lib/narrative/director/stat-rules";
import { NarrativeTransaction } from "@/lib/narrative/director/transaction";
import type { DynamicEvent } from "@/lib/narrative/events/registry";

/** Maximum evidence documents considered before context-budget packing. */
export const DIRECTOR_RETRIEVAL_CANDIDATE_LIMIT = 50;
/** Number of complete model calls allowed for one response, including one retry. */
export const DIRECTOR_MODEL_ATTEMPT_LIMIT = 2;
/** Vector retrieval components grouped as one injected dependency. */
export interface DirectorVectorSearch {
	index: InMemoryVectorIndex;
	embedder?: Embedder;
}

/** Validated runtime values needed by the director. */
export interface NarrativeDirectorConfig {
	maxContextTokens: number;
	reservedOutputTokens: number;
	tension: TensionConfig;
	tokenCounter: TokenCounter;
}

/** Dependencies for deterministic narrative orchestration. */
export interface NarrativeDirectorDependencies {
	promptRouter: PromptRouter;
	ledger: ContinuityLedger;
	tracker: TensionTracker;
	eventRegistry: EventRegistry;
	bm25: Bm25Index;
	vector: DirectorVectorSearch;
	reranker: Reranker;
	packer: (args: PackContextArgs) => PackedContext;
	llm: LlmClient;
	repository: NarrativeRepository;
	clock: () => number;
	rng: () => number;
	config: NarrativeDirectorConfig;
	statRules: StatRuleSet;
}

type ModelResponse =
	| z.infer<typeof refereeResponseSchema>
	| z.infer<typeof storytellerResponseSchema>;

type ParseResult =
	| { success: true; data: ModelResponse }
	| { success: false; reason: string };

/** Retry instruction appended after invalid or schema-incompatible model output. */
const MODEL_RETRY_INSTRUCTION =
	"Your previous response did not match the required JSON schema. Return corrected RAW JSON ONLY.";

/** Matches an optional leading/trailing ``` or ```json fence around an otherwise raw JSON body. */
const JSON_FENCE_PATTERN = /^```(?:json)?\s*([\s\S]*?)\s*```$/i;

/** Removes a markdown code fence the model may add despite JSON-mode instructions, without altering valid raw JSON. */
function stripJsonFences(raw: string): string {
	const match = JSON_FENCE_PATTERN.exec(raw.trim());
	return match ? match[1] : raw;
}

/**
 * Coordinates one RAG-backed narrative turn and commits all mutations under one expected ledger version.
 */
export class NarrativeDirector {
	readonly #promptRouter: PromptRouter;
	readonly #ledger: ContinuityLedger;
	readonly #tracker: TensionTracker;
	readonly #eventRegistry: EventRegistry;
	readonly #bm25: Bm25Index;
	readonly #vector: DirectorVectorSearch;
	readonly #reranker: Reranker;
	readonly #packer: (args: PackContextArgs) => PackedContext;
	readonly #llm: LlmClient;
	readonly #repository: NarrativeRepository;
	readonly #clock: () => number;
	readonly #rng: () => number;
	readonly #config: NarrativeDirectorConfig;
	readonly #statRules: StatRuleSet;
	readonly #indexedVectorIds = new Set<string>();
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
		this.#bm25 = dependencies.bm25;
		this.#vector = dependencies.vector;
		this.#reranker = dependencies.reranker;
		this.#packer = dependencies.packer;
		this.#llm = dependencies.llm;
		this.#repository = dependencies.repository;
		this.#clock = dependencies.clock;
		this.#rng = dependencies.rng;
		this.#config = dependencies.config;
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
		this.#bm25.clear();
		for (const document of documentMap.values()) {
			this.#bm25.add(document);
		}
		const lexicalResults = this.#bm25.search(searchText, DIRECTOR_RETRIEVAL_CANDIDATE_LIMIT);
		let vectorResults: ScoredDoc[] = [];
		if (this.#vector.embedder) {
			for (const id of this.#indexedVectorIds) {
				this.#vector.index.remove(id);
			}
			this.#indexedVectorIds.clear();
			const documentEntries = [...documentMap.entries()];
			const documentEmbeddings = await Promise.all(
				documentEntries.map(([, document]) => this.#vector.embedder?.embed(document.text)),
			);
			for (let index = 0; index < documentEntries.length; index += 1) {
				const [id] = documentEntries[index];
				const embedding = documentEmbeddings[index];
				if (!embedding) {
					continue;
				}
				this.#vector.index.add(id, embedding);
				this.#indexedVectorIds.add(id);
			}
			const queryEmbedding = await this.#vector.embedder.embed(searchText);
			vectorResults = this.#vector.index
				.search(queryEmbedding, DIRECTOR_RETRIEVAL_CANDIDATE_LIMIT)
				.filter((result) => result.score > 0)
				.flatMap((result) => {
					const document = documentMap.get(result.id);
					return document ? [{ docId: result.id, doc: document, score: result.score }] : [];
				});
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
		const response = modelOutput.data;
		const isRefereeResponse = prompt.kind === "referee";
		const narrativeText = "consequence" in response
			? response.consequence
			: response.narrativeText;
		const newPinnedFacts = response.newPinnedFacts;
		const resolvedFactIds = response.resolvedFactIds;

		// 7. Apply server-owned stat rules; rejected proposals are returned with reasons, never silently ignored.
		const statResolution = isRefereeResponse
			? this.#resolveStatChanges(
				(response as z.infer<typeof refereeResponseSchema>).statChanges,
				session.worldState,
				(response as z.infer<typeof refereeResponseSchema>).actionValid,
			)
			: { changes: [] as ResolvedStatChange[], values: {}, reasons: [] as string[] };
		const refereeRejectedAction =
			isRefereeResponse && !(response as z.infer<typeof refereeResponseSchema>).actionValid;
		if (refereeRejectedAction) {
			statResolution.reasons.unshift(
				`Referee rejected the action: ${(response as z.infer<typeof refereeResponseSchema>).consequence}`,
			);
		}

		// 8. Update tension and consider no more than one predicate- and cooldown-eligible event.
		this.#tracker.updateTension(context.rawTension, input.tick, context.tickSeconds);
		const activeFactIds = snapshot.facts.map((fact) => fact.id);
		const eligibleEvents = await this.#eventRegistry.eligible(
			session.level,
			context.tags,
			activeFactIds,
		);
		const triggeredEvent = this.#tracker.maybeTrigger(
			input.tick,
			session.notoriety,
			session.level,
			eligibleEvents,
			this.#rng,
			{ tags: context.tags, activeFactIds },
		);
		const completedNarrative = triggeredEvent
			? `${narrativeText}\n\n${triggeredEvent.promptFragment}`
			: narrativeText;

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
			confidence: isRefereeResponse && !(response as z.infer<typeof refereeResponseSchema>).actionValid
				? 0.5
				: 0.9,
		};
		const turnResult: TurnResult = {
			sessionId: input.sessionId,
			narrativeText: completedNarrative,
			refereeRejected: statResolution.reasons.length > 0,
			rejectionReason: statResolution.reasons,
			statChanges: statResolution.values,
			worldStateChanges: isRefereeResponse
				? {}
				: (response as z.infer<typeof storytellerResponseSchema>).worldStateChanges,
			triggeredEvent,
			ledgerVersion: beginVersion + 1,
			createdAtMs: this.#clock(),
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
				if (triggeredEvent) {
					const resolvedAtSeconds = input.tick * context.tickSeconds;
					const readyAtSeconds = resolvedAtSeconds + triggeredEvent.cooldownSeconds;
					await writer.saveEventCooldown(input.sessionId, triggeredEvent, readyAtSeconds);
					const globalReadyAtSeconds =
						resolvedAtSeconds + this.#config.tension.refractoryBaseSeconds * triggeredEvent.baseIntensity;
					await writer.saveGlobalEventCooldown(input.sessionId, globalReadyAtSeconds);
				}
			},
			afterCommit: triggeredEvent
				? [() => this.#tracker.onEventResolved(input.tick, context.tickSeconds, triggeredEvent.baseIntensity)]
				: [],
		});
		const committedVersion = await this.#ledger.commit(transaction);

		// 10. Return the completed result with the version assigned by the successful atomic commit.
		return { ...turnResult, ledgerVersion: committedVersion };
	}

	/**
	 * Evaluates tension and event-trigger rules for one turn without any model call.
	 * Intended for a caller (such as a Campaign's own Gemini-backed narration) that
	 * supplies its own RAG-retrieved context and writes its own player-facing prose;
	 * this method never generates narrative text and commits only when an event fires.
	 * @param input Validated player turn identifying the session and tick.
	 * @param context Scene tension and tag metadata, informed by the caller's RAG retrieval.
	 * @param evaluationContext Optional current Campaign level and RAG-retrieved active facts for event predicates.
	 * @returns The event triggered this turn (at most one), or null.
	 * @throws StaleStateError when another turn commits from the same earlier version.
	 */
	async evaluateDynamicEvent(
		input: PlayerInput,
		context: NarrativeContext,
		evaluationContext: DynamicEventEvaluationContext = {},
		options: { commit?: boolean } = {},
	): Promise<DynamicEvent | null> {
		const beginVersion = this.#ledger.version();
		const session = await this.#repository.loadSession(input.sessionId);
		if (!session) {
			throw new Error("Narrative session was not found");
		}

		const eventLevel = evaluationContext.level ?? session.level;
		const activeFactIds = [...new Set(evaluationContext.activeFactIds ?? [])];
		const tracker = options.commit === false ? this.#tracker.clone() : this.#tracker;
		tracker.updateTension(context.rawTension, input.tick, context.tickSeconds);
		const eligibleEvents = await this.#eventRegistry.eligible(eventLevel, context.tags, activeFactIds);
		const triggeredEvent = tracker.maybeTrigger(
			input.tick,
			session.notoriety,
			eventLevel,
			eligibleEvents,
			this.#rng,
			{ tags: context.tags, activeFactIds },
		);
		if (!triggeredEvent) {
			return null;
		}
		if (options.commit === false) {
			return triggeredEvent;
		}

		const transaction = new NarrativeTransaction({
			sessionId: input.sessionId,
			beginVersion,
			ledger: this.#ledger,
			repository: this.#repository,
			batch: { factsToPin: [], resolvedFactIds: [], ledgerEntries: [], turns: [] },
			persist: async (writer) => {
				const resolvedAtSeconds = input.tick * context.tickSeconds;
				const readyAtSeconds = resolvedAtSeconds + triggeredEvent.cooldownSeconds;
				await writer.saveEventCooldown(input.sessionId, triggeredEvent, readyAtSeconds);
				const globalReadyAtSeconds =
					resolvedAtSeconds + this.#config.tension.refractoryBaseSeconds * triggeredEvent.baseIntensity;
				await writer.saveGlobalEventCooldown(input.sessionId, globalReadyAtSeconds);
			},
			afterCommit: [() => this.#tracker.onEventResolved(input.tick, context.tickSeconds, triggeredEvent.baseIntensity)],
		});
		await this.#ledger.commit(transaction);

		return triggeredEvent;
	}

	/**
	 * Commits tension and an optional previously previewed event after its caller's turn succeeds.
	 * @param input Validated player turn identifying the session and tick.
	 * @param context The same scene context used to preview the event.
	 * @param event Event returned by evaluateDynamicEvent with commit disabled.
	 */
	async commitDynamicEventEvaluation(
		input: PlayerInput,
		context: NarrativeContext,
		event: DynamicEvent | null,
	): Promise<void> {
		this.#tracker.updateTension(context.rawTension, input.tick, context.tickSeconds);
		if (!event) {
			return;
		}
		const beginVersion = this.#ledger.version();
		const transaction = new NarrativeTransaction({
			sessionId: input.sessionId,
			beginVersion,
			ledger: this.#ledger,
			repository: this.#repository,
			batch: { factsToPin: [], resolvedFactIds: [], ledgerEntries: [], turns: [] },
			persist: async (writer) => {
				const resolvedAtSeconds = input.tick * context.tickSeconds;
				await writer.saveEventCooldown(input.sessionId, event, resolvedAtSeconds + event.cooldownSeconds);
				await writer.saveGlobalEventCooldown(
					input.sessionId,
					resolvedAtSeconds + this.#config.tension.refractoryBaseSeconds * event.baseIntensity,
				);
			},
			afterCommit: [() => this.#tracker.recordTriggeredEvent(event, input.tick, context.tickSeconds)],
		});
		await this.#ledger.commit(transaction);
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
		for (const entry of history) {
			const id = `LEDGER_${entry.timestampTick}_${documents.size}`;
			const entryTickMs = nowMs - Math.max(0, input.tick - entry.timestampTick) * context.tickSeconds * 1000;
			documents.set(id, {
				id,
				kind: "LEDGER",
				text: entry.summary,
				baseWeight: entry.confidence * 100,
				tick: entryTickMs,
				entities: [...entry.involvedEntities],
			});
		}
		return documents;
	}

	/** Parses JSON and validates it against the selected route, retrying exactly once. */
	async #completeWithOneRetry(
		prompt: RoutedPrompt,
		userMessage: string,
	): Promise<{ success: true; data: ModelResponse } | { success: false; raw: string; reason: string }> {
		let raw = "";
		let failureReason = "Model returned no response";
		for (let attempt = 0; attempt < DIRECTOR_MODEL_ATTEMPT_LIMIT; attempt += 1) {
			const systemPrompt = attempt === 0
				? prompt.systemPrompt
				: `${prompt.systemPrompt}\n\n${MODEL_RETRY_INSTRUCTION}`;
			try {
				raw = await this.#llm.complete(systemPrompt, userMessage, prompt.schema);
			} catch (error) {
				// The provider already exhausted its own retry/fallback policy; looping again would repeat a failure it cannot recover from.
				return { success: false, raw, reason: `Model request failed: ${this.#errorMessage(error)}` };
			}
			const validation = this.#parseResponse(prompt, raw);
			if (validation.success) {
				return validation;
			}
			failureReason = validation.reason;
		}
		return { success: false, raw, reason: failureReason };
	}

	/** Safely parses and validates model JSON without throwing on model-controlled content. */
	#parseResponse(prompt: RoutedPrompt, raw: string): ParseResult {
		let decoded: unknown;
		try {
			decoded = JSON.parse(stripJsonFences(raw));
		} catch {
			return { success: false, reason: "Model response was not valid JSON" };
		}
		const result = prompt.schema.safeParse(decoded);
		if (!result.success) {
			const reasons = result.error.issues.map((issue) => {
				const path = issue.path.map(String).join(".");
				return path ? `${path}: ${issue.message}` : issue.message;
			});
			return { success: false, reason: `Model response did not match its schema: ${reasons.join("; ")}` };
		}
		return { success: true, data: result.data };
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
			refereeRejected: true,
			rejectionReason,
			statChanges: {},
			worldStateChanges: {},
			triggeredEvent: null,
			ledgerVersion,
			createdAtMs: this.#clock(),
		};
	}

	/** Narrows unknown provider failures to a readable message. */
	#errorMessage(error: unknown): string {
		return error instanceof Error ? error.message : "Unknown provider error";
	}
}