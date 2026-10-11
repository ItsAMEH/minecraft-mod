// src/__tests__/narrative/director/narrative-director.test.ts
import { describe, expect, it, vi } from "vitest";
import type { LedgerEntry, PinnedFact, TurnPayload } from "@/lib/narrative/domain/types";
import { EventRegistry, type DynamicEvent } from "@/lib/narrative/events/registry";
import type { LlmClient } from "@/lib/narrative/llm/client";
import { ContinuityLedger } from "@/lib/narrative/ledger/continuity-ledger";
import { packContext } from "@/lib/narrative/ledger/context-packer";
import { GptTokenizerCounter } from "@/lib/narrative/retrieval/tokenizer";
import { Bm25Index } from "@/lib/narrative/retrieval/bm25-index";
import { HashingEmbedder, InMemoryVectorIndex } from "@/lib/narrative/retrieval/vector-index";
import { HeuristicReranker } from "@/lib/narrative/retrieval/reranker";
import { DEFAULT_TENSION_CONFIG, type TensionConfig } from "@/lib/narrative/tension/config";
import { TensionTracker } from "@/lib/narrative/tension/tracker";
import { createPacingConfig, type PacingConfig } from "@/lib/narrative/pacing/config";
import type {
	NarrativeSessionState,
	ResolvedStatChange,
	TurnResult,
} from "@/lib/narrative/director/contracts";
import { NarrativeDirector } from "@/lib/narrative/director/narrative-director";
import { DefaultPromptRouter } from "@/lib/narrative/director/prompt-router";
import { MapStatRuleSet } from "@/lib/narrative/director/stat-rules";
import { StaleStateError } from "@/lib/narrative/director/transaction";
import type {
	NarrativeRepository,
	NarrativeWriteTransaction,
} from "@/lib/narrative/persistence/repository";
import { createInitialPacingState } from "@/lib/narrative/pacing/state";

/** Test token counter whose exact counts are stable and inexpensive. */
const counter = new GptTokenizerCounter();

/** Minimal facts are not needed for these turn orchestration tests. */
function makeFact(id: string): PinnedFact {
	return {
		id,
		what: id,
		who: [],
		when: "now",
		where: "here",
		why: "test",
		priorityWeight: 10,
		permanent: false,
		createdTick: 0,
	};
}

/** Test double contract exposing call counts for assertions alongside the real LlmClient interface. */
interface CountedLlmClient extends LlmClient {
	readonly calls: number;
}

/** Sequential fake provider supporting deterministic responses and delayed side effects. */
class FakeLlmClient implements CountedLlmClient {
	readonly #responses: string[];
	readonly #afterComplete?: () => Promise<void>;
	#calls = 0;

	constructor(responses: string[], afterComplete?: () => Promise<void>) {
		this.#responses = responses;
		this.#afterComplete = afterComplete;
	}

	get calls(): number {
		return this.#calls;
	}

	async complete(): Promise<string> {
		const response = this.#responses[Math.min(this.#calls, this.#responses.length - 1)] ?? "";
		this.#calls += 1;
		await this.#afterComplete?.();
		return response;
	}
}

/** In-memory CAS repository used to observe transaction writes and version increments. */
class FakeNarrativeRepository implements NarrativeRepository {
	readonly facts = new Map<string, PinnedFact>();
	readonly history: LedgerEntry[] = [];
	readonly turns: TurnPayload[] = [];
	readonly results: TurnResult[] = [];
	readonly statWrites: ResolvedStatChange[][] = [];
	readonly session: NarrativeSessionState = {
		id: "SESSION_A",
		ownerId: "USER_A",
		notoriety: 10,
		level: 3,
		ledgerVersion: 0,
		nextEventEligibleAtSeconds: 0,
		worldState: { health: 9 },
		pacing: createInitialPacingState(),
	};
	#tail: Promise<void> = Promise.resolve();

	async loadSession(id: string): Promise<NarrativeSessionState | null> {
		return id === this.session.id ? { ...this.session, worldState: { ...this.session.worldState } } : null;
	}

	async saveTurnResult(_sessionId: string, result: TurnResult): Promise<void> {
		this.results.push(result);
	}

	async loadFacts(): Promise<PinnedFact[]> {
		return [...this.facts.values()];
	}

	async loadLedger(): Promise<LedgerEntry[]> {
		return [...this.history];
	}

	async loadTurns(): Promise<TurnPayload[]> {
		return [...this.turns];
	}

	async loadEventCooldowns(): Promise<[]> {
		return [];
	}

	withVersion<Result>(
		id: string,
		expectedVersion: number,
		operation: (transaction: NarrativeWriteTransaction) => Promise<Result>,
	): Promise<Result> {
		const result = this.#tail.then(async () => {
			if (id !== this.session.id || this.session.ledgerVersion !== expectedVersion) {
				throw new StaleStateError();
			}
			const resultValue = await operation({
				pinFacts: async (_sessionId, facts) => {
					for (const fact of facts) {
						this.facts.set(fact.id, { ...fact, who: [...fact.who] });
					}
				},
				resolveFacts: async (_sessionId, ids) => {
					for (const id of ids) {
						this.facts.delete(id);
					}
				},
				addLedgerEntry: async (_sessionId, entry) => {
					this.history.push(entry);
				},
				appendTurns: async (_sessionId, payloads) => {
					this.turns.push(...payloads);
				},
				applyStatChanges: async (_sessionId, changes) => {
					this.statWrites.push(changes);
					for (const change of changes) {
						this.session.worldState[change.stat] = change.value;
					}
				},
				saveTurnResult: async (_sessionId, turnResult) => {
					this.results.push(turnResult);
				},
				savePacingState: async (_sessionId, pacing) => {
					this.session.pacing = pacing;
				},
				saveEventCooldown: async () => undefined,
				saveGlobalEventCooldown: async (_sessionId, readyAtSeconds) => {
					this.session.nextEventEligibleAtSeconds = readyAtSeconds;
				},
			});

			this.session.ledgerVersion += 1;
			return resultValue;
		});
		this.#tail = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}
}

/** Fails every call, mirroring a provider that already exhausted its own retry/fallback policy. */
class ThrowingLlmClient implements CountedLlmClient {
	#calls = 0;

	get calls(): number {
		return this.#calls;
	}

	async complete(): Promise<string> {
		this.#calls += 1;
		throw new Error("provider unavailable");
	}
}

/** Builds a complete test director around one fake model and one isolated session. */
function makeHarness(
	responses: string[],
	options: {
		afterComplete?: () => Promise<void>;
		rules?: Readonly<Record<string, { min: number; max: number; locked: boolean }>>;
		llm?: CountedLlmClient;
		eventRegistry?: EventRegistry;
		rng?: () => number;
		pacingEnabled?: boolean;
		pacingOverrides?: Partial<PacingConfig>;
		trackerConfig?: TensionConfig;
	} = {},
) {
	const ledger = new ContinuityLedger({ tokenCounter: counter, now: () => 0 });
	const repository = new FakeNarrativeRepository();
	const llm = options.llm ?? new FakeLlmClient(responses, options.afterComplete);
	const clock = (): number => 1_000_000;
	const embedder = new HashingEmbedder(16);
	const trackerConfig = options.trackerConfig ?? DEFAULT_TENSION_CONFIG;
	const tracker = new TensionTracker(trackerConfig);
	const director = new NarrativeDirector({
		promptRouter: new DefaultPromptRouter(),
		ledger,
		tracker,
		eventRegistry: options.eventRegistry ?? new EventRegistry(),
		createBm25: () => new Bm25Index(),
		vector: { createIndex: () => new InMemoryVectorIndex(embedder.dim), embedder },
		reranker: new HeuristicReranker(clock),
		packer: packContext,
		llm,
		repository,
		clock,
		rng: options.rng ?? (() => 0.5),
		config: {
			maxContextTokens: 20_000,
			reservedOutputTokens: 100,
			tension: trackerConfig,
			tokenCounter: counter,
			pacing: createPacingConfig({
				enabled: options.pacingEnabled ?? true,
				...options.pacingOverrides,
			}),
		},
		statRules: new MapStatRuleSet(options.rules ?? {}),
	});
	return { director, ledger, repository, llm, tracker };
}

const context = {
	tickSeconds: 1,
	rawTension: 0,
	entities: [],
	location: "hall",
	timePhase: "night",
	tags: [],
};

const input = {
	sessionId: "SESSION_A",
	type: "WRITTEN_NARRATIVE" as const,
	rawText: "I inspect the old gate.",
	tick: 1,
};

/** Creates a schema-valid storyteller response. */
function storytellerResponse(text = "The gate shudders."): string {
	return JSON.stringify({
		narrativeText: text,
		worldStateChanges: {},
		newPinnedFacts: [],
		resolvedFactIds: [],
	});
}

describe("NarrativeDirector", () => {
	it("warns once when relaxation crosses 30 story turns", async () => {
		const harness = makeHarness([]);
		harness.repository.session.pacing = {
			...createInitialPacingState(),
			storyTurn: 30,
			phaseSinceStoryTurn: 0,
		};
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

		await harness.director.previewDynamicEvent(input, context);

		expect(warn).toHaveBeenCalledWith(
			"Narrative pacing remained in RELAXATION for more than 30 story turns.",
			expect.objectContaining({ sessionId: input.sessionId, turnsInRelaxation: 31 }),
		);
		warn.mockRestore();
	});

	it("commits a valid turn and increments both ledger and repository versions", async () => {
		const harness = makeHarness([storytellerResponse()]);

		const result = await harness.director.processTurn(input, context);

		expect(result.narrativeText).toBe("The gate shudders.");
		expect(result.status).toBe("OK");
		expect(result.refereeRejected).toBe(false);
		expect(result.ledgerVersion).toBe(1);
		expect(harness.ledger.version()).toBe(1);
		expect(harness.repository.session.ledgerVersion).toBe(1);
		expect(harness.repository.session.pacing.storyTurn).toBe(1);
		expect(result.pacing?.eventAction).toBe("NONE");
		expect(harness.repository.turns.map((turn) => turn.role)).toEqual(["player", "director"]);
	});

	it("retries invalid JSON once and leaves ledger and repository unchanged", async () => {
		const harness = makeHarness(["not json", "still not json"]);

		const result = await harness.director.processTurn(input, context);

		expect(harness.llm.calls).toBe(2);
		expect(result.refereeRejected).toBe(true);
		expect(result.narrativeText).toBe("still not json");
		expect(result.ledgerVersion).toBe(0);
		expect(harness.ledger.version()).toBe(0);
		expect(harness.repository.session.ledgerVersion).toBe(0);
		expect(harness.repository.turns).toEqual([]);
		expect(result.status).toBe("MODEL_FAILED");
	});

	it("rejects a stale model result without performing partial repository writes", async () => {
		const ledgerReference: { current: ContinuityLedger | undefined } = {
			current: undefined,
		};
		const harness = makeHarness([storytellerResponse()], {
			afterComplete: async () => {
				await ledgerReference.current?.pinFact(makeFact("CONCURRENT_FACT"));
			},
		});
		ledgerReference.current = harness.ledger;

		await expect(harness.director.processTurn(input, { ...context, rawTension: 1 })).rejects.toBeInstanceOf(StaleStateError);
		expect(harness.tracker.tension).toBe(0);
		expect(harness.repository.session.ledgerVersion).toBe(0);
		expect(harness.repository.turns).toEqual([]);
		expect(harness.repository.history).toEqual([]);
		expect(harness.repository.session.pacing.storyTurn).toBe(0);
	});

	it("applies tension to the real tracker only after a successful commit", async () => {
		const harness = makeHarness([storytellerResponse()]);

		await harness.director.processTurn(input, { ...context, rawTension: 1 });

		expect(harness.tracker.tension).toBeCloseTo(0.2);
	});

	it("clamps a stat proposal to its injected server-owned range", async () => {
		const response = JSON.stringify({
			actionValid: true,
			statChanges: {
				health: { stat: "health", op: "ADD", value: 100, min: 0, max: 1000 },
			},
			consequence: "The blow lands.",
			newPinnedFacts: [],
			resolvedFactIds: [],
		});
		const harness = makeHarness([response], {
			rules: { health: { min: 0, max: 10, locked: false } },
		});

		const result = await harness.director.processTurn(
			{ ...input, type: "SELECTION_CHOICE" },
			context,
		);

		expect(result.statChanges).toEqual({ health: 10 });
		expect(harness.repository.statWrites[0][0].value).toBe(10);
		expect(harness.repository.session.worldState.health).toBe(10);
	});

	it("realizes delivered event seeds when enabled and keeps legacy text when disabled", async () => {
		const stormEvent: DynamicEvent = {
			id: "REALIZED_STORM",
			category: "environmental",
			minLevel: 0,
			baseIntensity: 1,
			requiredTags: [],
			forbiddenFactIds: [],
			promptFragment: "A storm gathers beyond the ridge.",
			weight: 1,
			cooldownSeconds: 0,
		};
		const eventRegistry = new EventRegistry();
		await eventRegistry.register(stormEvent);
		const trackerConfig = {
			...DEFAULT_TENSION_CONFIG,
			lambdaBase: 1,
			lambda0: 0,
			tMinSeconds: 0,
			lambdaMax: 1,
			refractoryBaseSeconds: 0,
		};
		const pacingOverrides = {
			minTurnsBetweenEvents: 1,
			rampTurns: 1,
			openTagBeats: { travel: "TRAVEL" as const },
		};
		const turnContext = { ...context, tags: ["travel"] };
		const turnInput = { ...input, tick: 210 };
		const makeEventReadyHarness = (responses: string[], realizeEventsWithModel: boolean) => {
			const harness = makeHarness(responses, {
				eventRegistry,
				rng: () => 0,
				pacingOverrides: { ...pacingOverrides, realizeEventsWithModel },
				trackerConfig,
			});
			harness.repository.session.pacing = {
				...createInitialPacingState(),
				phase: "BUILD_UP",
				storyTurn: 10,
			};
			return harness;
		};

		const legacy = makeEventReadyHarness([storytellerResponse()], false);
		const legacyResult = await legacy.director.processTurn(turnInput, turnContext);
		expect(legacyResult.narrativeText).toContain(stormEvent.promptFragment);
		expect(legacy.llm.calls).toBe(1);

		const realized = makeEventReadyHarness([
			storytellerResponse("The wagon slows."),
			'{"eventText":"Thunder rolls over the ridge, and the horses turn toward the darkening sky."}',
		], true);
		const realizedResult = await realized.director.processTurn(turnInput, turnContext);
		expect(realizedResult.narrativeText).toContain(
			"Thunder rolls over the ridge, and the horses turn toward the darkening sky.",
		);
		expect(realizedResult.narrativeText).not.toContain(stormEvent.promptFragment);
		expect(realized.llm.calls).toBe(2);

		const invalidRealization = makeEventReadyHarness([
			storytellerResponse(),
			"invalid event JSON",
			"still invalid event JSON",
		], true);
		const fallbackResult = await invalidRealization.director.processTurn(turnInput, turnContext);
		expect(fallbackResult.status).toBe("OK");
		expect(fallbackResult.narrativeText).toContain(stormEvent.promptFragment);
		expect(invalidRealization.llm.calls).toBe(3);
	});

	it("persists invalid referee turns but discards their fact and event proposals", async () => {
		const response = JSON.stringify({
			actionValid: false,
			statChanges: {},
			consequence: "The sealed gate cannot be opened from this side.",
			newPinnedFacts: [makeFact("PROPOSED_FACT")],
			resolvedFactIds: ["EXISTING_FACT"],
		});
		const eventRegistry = new EventRegistry();
		await eventRegistry.register({
			id: "DUE_EVENT",
			category: "omen",
			minLevel: 0,
			baseIntensity: 1,
			requiredTags: [],
			forbiddenFactIds: [],
			promptFragment: "A due event.",
			weight: 1,
			cooldownSeconds: 0,
		});
		const harness = makeHarness([response], { eventRegistry, rng: () => 0 });
		harness.repository.facts.set("EXISTING_FACT", makeFact("EXISTING_FACT"));

		const result = await harness.director.processTurn(
			{ ...input, type: "SELECTION_CHOICE", tick: 210 },
			context,
		);

		expect(result.status).toBe("ACTION_REJECTED");
		expect(result.refereeRejected).toBe(true);
		expect(result.rejectionReason).toEqual([
			"Referee rejected the action: The sealed gate cannot be opened from this side.",
		]);
		expect(result.statWarnings).toEqual([]);
		expect(result.triggeredEvent).toBeNull();
		expect(harness.repository.facts.has("PROPOSED_FACT")).toBe(false);
		expect(harness.repository.facts.has("EXISTING_FACT")).toBe(true);
		expect(harness.repository.turns.map((turn) => turn.role)).toEqual(["player", "director"]);
		expect(harness.repository.history[0].confidence).toBe(0.5);
		expect(harness.repository.history[0].sourceFactIds).toEqual([]);
		expect(harness.ledger.version()).toBe(1);
		expect(harness.repository.session.pacing.storyTurn).toBe(0);
	});

	it("keeps rejected stat proposals as warnings on an otherwise valid action", async () => {
		const response = JSON.stringify({
			actionValid: true,
			statChanges: {
				unknown: { stat: "unknown", op: "ADD", value: 1, min: 0, max: 5 },
			},
			consequence: "The blow lands.",
			newPinnedFacts: [],
			resolvedFactIds: [],
		});
		const harness = makeHarness([response]);

		const result = await harness.director.processTurn(
			{ ...input, type: "SELECTION_CHOICE" },
			context,
		);

		expect(result.status).toBe("OK");
		expect(result.refereeRejected).toBe(false);
		expect(result.rejectionReason).toEqual([]);
		expect(result.statWarnings).toEqual(["Rejected unknown stat unknown"]);
	});

	it("allows exactly one concurrent commit from a shared version", async () => {
		const harness = makeHarness([storytellerResponse("The bell rings.")]);
		const results = await Promise.allSettled([
			harness.director.processTurn(input, context),
			harness.director.processTurn(input, context),
		]);
		const successes = results.filter((result) => result.status === "fulfilled");
		const failures = results.filter((result) => result.status === "rejected");

		expect(successes).toHaveLength(1);
		expect(failures).toHaveLength(1);
		expect(failures[0].status === "rejected" && failures[0].reason).toBeInstanceOf(StaleStateError);
		expect(harness.repository.session.ledgerVersion).toBe(1);
		expect(harness.ledger.version()).toBe(1);
	});

	it("stops after one provider failure instead of repeating an unrecoverable request", async () => {
		const llm = new ThrowingLlmClient();
		const harness = makeHarness([], { llm });

		const result = await harness.director.processTurn(input, context);

		expect(llm.calls).toBe(1);
		expect(result.refereeRejected).toBe(true);
		expect(result.rejectionReason).toEqual(["Model request failed: provider unavailable"]);
		expect(result.ledgerVersion).toBe(0);
		expect(harness.ledger.version()).toBe(0);
		expect(harness.repository.turns).toEqual([]);
	});

	it("retries once and rejects when JSON is syntactically valid but fails the response schema", async () => {
		const schemaInvalid = JSON.stringify({ unexpectedField: true });
		const harness = makeHarness([schemaInvalid, schemaInvalid]);

		const result = await harness.director.processTurn(input, context);

		expect(harness.llm.calls).toBe(2);
		expect(result.refereeRejected).toBe(true);
		expect(result.rejectionReason[0]).toContain("Model response did not match its schema");
		expect(result.ledgerVersion).toBe(0);
		expect(harness.repository.turns).toEqual([]);
	});

	it("defensively parses a schema-valid response wrapped in a markdown JSON fence", async () => {
		const fenced = "```json\n" + storytellerResponse("The gate shudders quietly.") + "\n```";
		const harness = makeHarness([fenced]);

		const result = await harness.director.processTurn(input, context);

		expect(result.narrativeText).toBe("The gate shudders quietly.");
		expect(result.refereeRejected).toBe(false);
		expect(result.ledgerVersion).toBe(1);
	});

	it("evaluateDynamicEvent triggers an event and commits cooldowns without calling the model", async () => {
		const stormEvent: DynamicEvent = {
			id: "STORM",
			category: "environmental",
			minLevel: 0,
			baseIntensity: 2,
			requiredTags: [],
			forbiddenFactIds: [],
			promptFragment: "A storm rolls in from the coast.",
			weight: 1,
			cooldownSeconds: 120,
		};
		const eventRegistry = new EventRegistry();
		await eventRegistry.register(stormEvent);
		const harness = makeHarness([], { eventRegistry, pacingEnabled: false });

		const triggeredEvent = await harness.director.evaluateDynamicEvent(
			{ ...input, tick: 210 },
			{ ...context, tickSeconds: 1 },
		);

		expect(harness.llm.calls).toBe(0);
		expect(triggeredEvent?.id).toBe("STORM");
		expect(harness.ledger.version()).toBe(1);
		expect(harness.repository.session.ledgerVersion).toBe(1);
		expect(harness.repository.turns).toEqual([]);
		expect(harness.repository.history).toEqual([]);
	});

	it("previews dynamic events without consuming cooldowns, then commits them after the caller succeeds", async () => {
		const stormEvent: DynamicEvent = {
			id: "STORM",
			category: "environmental",
			minLevel: 0,
			baseIntensity: 2,
			requiredTags: [],
			forbiddenFactIds: [],
			promptFragment: "A storm rolls in from the coast.",
			weight: 1,
			cooldownSeconds: 120,
		};
		const eventRegistry = new EventRegistry();
		await eventRegistry.register(stormEvent);
		const harness = makeHarness([], { eventRegistry, pacingEnabled: false });
		const eventInput = { ...input, tick: 210 };
		const eventContext = { ...context, tickSeconds: 1 };

		const preview = await harness.director.evaluateDynamicEvent(eventInput, eventContext, {}, { commit: false });

		expect(preview?.id).toBe("STORM");
		expect(harness.ledger.version()).toBe(0);
		expect(harness.repository.session.ledgerVersion).toBe(0);

		await harness.director.commitDynamicEventEvaluation(eventInput, eventContext, preview);

		expect(harness.ledger.version()).toBe(1);
		expect(harness.repository.session.ledgerVersion).toBe(1);
		expect(harness.repository.turns).toEqual([]);
	});

	it("evaluateDynamicEvent returns null and leaves state unchanged when no event fires", async () => {
		const harness = makeHarness([], { pacingEnabled: false });

		const triggeredEvent = await harness.director.evaluateDynamicEvent(
			{ ...input, tick: 1 },
			{ ...context, tickSeconds: 1 },
		);

		expect(harness.llm.calls).toBe(0);
		expect(triggeredEvent).toBeNull();
		expect(harness.ledger.version()).toBe(0);
		expect(harness.repository.session.ledgerVersion).toBe(0);
	});

	it("previews and atomically commits the external path's pacing state with a delivered event", async () => {
		const eventRegistry = new EventRegistry();
		await eventRegistry.register({
			id: "EXTERNAL_EVENT",
			category: "environmental",
			minLevel: 0,
			baseIntensity: 1,
			requiredTags: [],
			forbiddenFactIds: [],
			promptFragment: "A light flashes on the horizon.",
			weight: 1,
			cooldownSeconds: 0,
		});
		const harness = makeHarness([], {
			eventRegistry,
			rng: () => 0,
			pacingOverrides: {
				minTurnsBetweenEvents: 1,
				rampTurns: 1,
				openTagBeats: { travel: "TRAVEL" },
			},
			trackerConfig: {
				...DEFAULT_TENSION_CONFIG,
				lambdaBase: 1,
				lambda0: 0,
				tMinSeconds: 0,
				lambdaMax: 1,
				refractoryBaseSeconds: 0,
			},
		});
		harness.repository.session.pacing = {
			...createInitialPacingState(),
			phase: "BUILD_UP",
			storyTurn: 10,
		};
		const eventInput = { ...input, tick: 210 };
		const eventContext = { ...context, tickSeconds: 1, tags: ["travel"] };
		const preview = await harness.director.previewDynamicEvent(
			eventInput,
			eventContext,
			{ turnSignals: {} },
		);

		expect(preview.action).toBe("DELIVER");
		expect(preview.event?.id).toBe("EXTERNAL_EVENT");
		expect(harness.repository.session.pacing.storyTurn).toBe(10);
		expect(harness.tracker.eventReadyAtSeconds("EXTERNAL_EVENT")).toBeUndefined();

		await harness.director.commitDynamicEventEvaluation(eventInput, eventContext, preview);

		expect(harness.repository.session.pacing.storyTurn).toBe(11);
		expect(harness.repository.session.pacing.recentEvents).toEqual([
			{ id: "EXTERNAL_EVENT", category: "environmental", intensity: 1, storyTurn: 11 },
		]);
		expect(harness.tracker.eventReadyAtSeconds("EXTERNAL_EVENT")).toBe(210);
	});

	it("discards an external pacing preview when its repository commit is stale", async () => {
		const eventRegistry = new EventRegistry();
		await eventRegistry.register({
			id: "STALE_EVENT",
			category: "environmental",
			minLevel: 0,
			baseIntensity: 1,
			requiredTags: [],
			forbiddenFactIds: [],
			promptFragment: "A light flashes on the horizon.",
			weight: 1,
			cooldownSeconds: 0,
		});
		const harness = makeHarness([], {
			eventRegistry,
			rng: () => 0,
			pacingOverrides: {
				minTurnsBetweenEvents: 1,
				rampTurns: 1,
				openTagBeats: { travel: "TRAVEL" },
			},
			trackerConfig: {
				...DEFAULT_TENSION_CONFIG,
				lambdaBase: 1,
				lambda0: 0,
				tMinSeconds: 0,
				lambdaMax: 1,
				refractoryBaseSeconds: 0,
			},
		});
		harness.repository.session.pacing = {
			...createInitialPacingState(),
			phase: "BUILD_UP",
			storyTurn: 10,
		};
		const eventInput = { ...input, tick: 210 };
		const eventContext = { ...context, tickSeconds: 1, tags: ["travel"], rawTension: 0.2 };
		const preview = await harness.director.previewDynamicEvent(
			eventInput,
			eventContext,
			{ turnSignals: {} },
		);
		const persistedPacing = harness.repository.session.pacing;
		await harness.ledger.pinFact(makeFact("CONCURRENT"));
		harness.repository.session.ledgerVersion = 1;

		await expect(
			harness.director.commitDynamicEventEvaluation(eventInput, eventContext, preview),
		).rejects.toBeInstanceOf(StaleStateError);
		expect(harness.repository.session.pacing).toBe(persistedPacing);
		expect(harness.tracker.tension).toBe(0);
		expect(harness.tracker.eventReadyAtSeconds("STALE_EVENT")).toBeUndefined();
	});

	it("evaluateDynamicEvent uses campaign level and retrieved RAG facts for event predicates", async () => {
		const levelEvent: DynamicEvent = {
			id: "LEVEL_EVENT",
			category: "opportunity",
			minLevel: 4,
			baseIntensity: 1,
			requiredTags: [],
			forbiddenFactIds: ["RETRIEVED_FACT"],
			promptFragment: "A level-appropriate event begins.",
			weight: 1,
			cooldownSeconds: 120,
		};
		const eventRegistry = new EventRegistry();
		await eventRegistry.register(levelEvent);
		const harness = makeHarness([], { eventRegistry, pacingEnabled: false });

		const triggeredEvent = await harness.director.evaluateDynamicEvent(
			{ ...input, tick: 210 },
			{ ...context, tickSeconds: 1 },
			{ level: 4, activeFactIds: [] },
		);

		expect(triggeredEvent?.id).toBe("LEVEL_EVENT");

		const blockedHarness = makeHarness([], { eventRegistry, pacingEnabled: false });
		const blockedEvent = await blockedHarness.director.evaluateDynamicEvent(
			{ ...input, tick: 210 },
			{ ...context, tickSeconds: 1 },
			{ level: 4, activeFactIds: ["RETRIEVED_FACT"] },
		);

		expect(blockedEvent).toBeNull();
		expect(blockedHarness.llm.calls).toBe(0);
	});
});