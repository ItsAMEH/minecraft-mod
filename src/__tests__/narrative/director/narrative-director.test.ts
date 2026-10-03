// src/__tests__/narrative/director/narrative-director.test.ts
import { describe, expect, it } from "vitest";
import type { LedgerEntry, PinnedFact, TurnPayload } from "@/lib/narrative/domain/types";
import { EventRegistry, type DynamicEvent } from "@/lib/narrative/events/registry";
import type { LlmClient } from "@/lib/narrative/llm/client";
import { ContinuityLedger } from "@/lib/narrative/ledger/continuity-ledger";
import { packContext } from "@/lib/narrative/ledger/context-packer";
import { GptTokenizerCounter } from "@/lib/narrative/retrieval/tokenizer";
import { Bm25Index } from "@/lib/narrative/retrieval/bm25-index";
import { HashingEmbedder, InMemoryVectorIndex } from "@/lib/narrative/retrieval/vector-index";
import { HeuristicReranker } from "@/lib/narrative/retrieval/reranker";
import { DEFAULT_TENSION_CONFIG } from "@/lib/narrative/tension/config";
import { TensionTracker } from "@/lib/narrative/tension/tracker";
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
	} = {},
) {
	const ledger = new ContinuityLedger({ tokenCounter: counter, now: () => 0 });
	const repository = new FakeNarrativeRepository();
	const llm = options.llm ?? new FakeLlmClient(responses, options.afterComplete);
	const clock = (): number => 1_000_000;
	const embedder = new HashingEmbedder(16);
	const director = new NarrativeDirector({
		promptRouter: new DefaultPromptRouter(),
		ledger,
		tracker: new TensionTracker(DEFAULT_TENSION_CONFIG),
		eventRegistry: options.eventRegistry ?? new EventRegistry(),
		bm25: new Bm25Index(),
		vector: { index: new InMemoryVectorIndex(embedder.dim), embedder },
		reranker: new HeuristicReranker(clock),
		packer: packContext,
		llm,
		repository,
		clock,
		rng: () => 0.5,
		config: {
			maxContextTokens: 20_000,
			reservedOutputTokens: 100,
			tension: DEFAULT_TENSION_CONFIG,
			tokenCounter: counter,
		},
		statRules: new MapStatRuleSet(options.rules ?? {}),
	});
	return { director, ledger, repository, llm };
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
	it("commits a valid turn and increments both ledger and repository versions", async () => {
		const harness = makeHarness([storytellerResponse()]);

		const result = await harness.director.processTurn(input, context);

		expect(result.narrativeText).toBe("The gate shudders.");
		expect(result.refereeRejected).toBe(false);
		expect(result.ledgerVersion).toBe(1);
		expect(harness.ledger.version()).toBe(1);
		expect(harness.repository.session.ledgerVersion).toBe(1);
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

		await expect(harness.director.processTurn(input, context)).rejects.toBeInstanceOf(StaleStateError);
		expect(harness.repository.session.ledgerVersion).toBe(0);
		expect(harness.repository.turns).toEqual([]);
		expect(harness.repository.history).toEqual([]);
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

	it("returns a rejection reason for an invalid referee action without stat changes", async () => {
		const response = JSON.stringify({
			actionValid: false,
			statChanges: {},
			consequence: "The sealed gate cannot be opened from this side.",
			newPinnedFacts: [],
			resolvedFactIds: [],
		});
		const harness = makeHarness([response]);

		const result = await harness.director.processTurn(
			{ ...input, type: "SELECTION_CHOICE" },
			context,
		);

		expect(result.refereeRejected).toBe(true);
		expect(result.rejectionReason).toContain(
			"Referee rejected the action: The sealed gate cannot be opened from this side.",
		);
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
		const harness = makeHarness([], { eventRegistry });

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
		const harness = makeHarness([], { eventRegistry });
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
		const harness = makeHarness([]);

		const triggeredEvent = await harness.director.evaluateDynamicEvent(
			{ ...input, tick: 1 },
			{ ...context, tickSeconds: 1 },
		);

		expect(harness.llm.calls).toBe(0);
		expect(triggeredEvent).toBeNull();
		expect(harness.ledger.version()).toBe(0);
		expect(harness.repository.session.ledgerVersion).toBe(0);
	});

	it("evaluateDynamicEvent uses campaign level and retrieved RAG facts for event predicates", async () => {
		const levelEvent: DynamicEvent = {
			id: "LEVEL_EVENT",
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
		const harness = makeHarness([], { eventRegistry });

		const triggeredEvent = await harness.director.evaluateDynamicEvent(
			{ ...input, tick: 210 },
			{ ...context, tickSeconds: 1 },
			{ level: 4, activeFactIds: [] },
		);

		expect(triggeredEvent?.id).toBe("LEVEL_EVENT");

		const blockedHarness = makeHarness([], { eventRegistry });
		const blockedEvent = await blockedHarness.director.evaluateDynamicEvent(
			{ ...input, tick: 210 },
			{ ...context, tickSeconds: 1 },
			{ level: 4, activeFactIds: ["RETRIEVED_FACT"] },
		);

		expect(blockedEvent).toBeNull();
		expect(blockedHarness.llm.calls).toBe(0);
	});
});