import 'server-only';
// src/lib/narrative/persistence/prisma-repository.ts
/** Stage 5 assumption: SQLite stores string arrays and optional embeddings in JSON columns and maps them to arrays at this boundary. */

import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { LedgerEntry, PinnedFact, TurnPayload } from "@/lib/narrative/domain/types";
import { prisma as defaultPrisma } from "@/lib/prisma";
import type {
	NarrativeSessionState,
	TurnResult,
} from "@/lib/narrative/director/contracts";
import { StaleStateError } from "@/lib/narrative/director/transaction";
import { parsePacingState } from "@/lib/narrative/pacing/state";
import type {
	NarrativeRepository,
	NarrativeCooldownState,
	NarrativeWriteTransaction,
} from "@/lib/narrative/persistence/repository";

const jsonObjectSchema = z.record(z.string(), z.unknown());

/** Converts a Prisma JSON array to a defensive string-array copy. */
function readStringArray(value: Prisma.JsonValue): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value.filter((entry): entry is string => typeof entry === "string");
}

/** Converts persisted JSON text into a plain record, falling back to an empty object. */
function readJsonRecord(value: string): Record<string, unknown> {
	try {
		const parsed: unknown = JSON.parse(value);
		const result = jsonObjectSchema.safeParse(parsed);
		return result.success ? result.data : {};
	} catch {
		return {};
	}
}

/** Serializes JSON-safe values for SQLite string-backed world-state storage. */
function serializeJson(value: unknown): string {
	const serialized = JSON.stringify(value);
	if (serialized === undefined) {
		throw new TypeError("Value is not JSON serializable");
	}
	return serialized;
}

/** Converts a JSON-safe value into Prisma's input JSON representation. */
function toPrismaJson(value: unknown): Prisma.InputJsonValue {
	if (value === null) {
		throw new TypeError("A root JSON value cannot be null");
	}
	if (typeof value === "string" || typeof value === "boolean") {
		return value;
	}
	if (typeof value === "number") {
		if (!Number.isFinite(value)) {
			throw new TypeError("JSON numbers must be finite");
		}
		return value;
	}
	if (Array.isArray(value)) {
		return value.map((entry) => toPrismaJson(entry));
	}
	if (typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([key, entry]) => [
				key,
				entry === null ? null : toPrismaJson(entry),
			]),
		) as Prisma.InputJsonObject;
	}
	throw new TypeError("Value is not JSON serializable");
}

/** Maps a Prisma pinned-fact row to the domain fact contract. */
function mapFact(row: {
	factId: string;
	what: string;
	who: Prisma.JsonValue;
	whenLabel: string;
	whereLabel: string;
	why: string;
	priorityWeight: number;
	permanent: boolean;
	createdTick: number;
	supersedesId: string | null;
}): PinnedFact {
	return {
		id: row.factId,
		what: row.what,
		who: readStringArray(row.who),
		when: row.whenLabel,
		where: row.whereLabel,
		why: row.why,
		priorityWeight: row.priorityWeight,
		permanent: row.permanent,
		createdTick: row.createdTick,
		...(row.supersedesId === null ? {} : { supersedesId: row.supersedesId }),
	};
}

/** Maps a Prisma ledger row to the domain ledger contract. */
function mapLedgerEntry(row: {
	timestampTick: number;
	summary: string;
	involvedEntities: Prisma.JsonValue;
	sourceFactIds: Prisma.JsonValue;
	confidence: number;
}): LedgerEntry {
	return {
		timestampTick: row.timestampTick,
		summary: row.summary,
		involvedEntities: readStringArray(row.involvedEntities),
		sourceFactIds: readStringArray(row.sourceFactIds),
		confidence: row.confidence,
	};
}

/** Prisma-backed SQLite repository with transaction-scoped optimistic versioning. */
export class PrismaNarrativeRepository implements NarrativeRepository {
	readonly #prisma: PrismaClient;

	/** Creates the repository around the shared Prisma singleton or an injected client. */
	constructor(client: PrismaClient = defaultPrisma) {
		this.#prisma = client;
	}

	/** Loads session counters and JSON world state. */
	async loadSession(id: string): Promise<NarrativeSessionState | null> {
		const session = await this.#prisma.narrativeSession.findUnique({ where: { id } });
		if (!session) {
			return null;
		}
		return {
			id: session.id,
			ownerId: session.ownerId,
			notoriety: session.notoriety,
			level: session.level,
			ledgerVersion: session.ledgerVersion,
			nextEventEligibleAtSeconds: session.nextEventEligibleAtSeconds,
			worldState: readJsonRecord(session.worldStateJson),
			pacing: parsePacingState(session.pacingState),
		};
	}

	/** Saves a standalone turn result onto the newest director turn. */
	async saveTurnResult(sessionId: string, result: TurnResult): Promise<void> {
		await this.#prisma.$transaction(async (transaction) => {
			const latestDirectorTurn = await transaction.turnRow.findFirst({
				where: { sessionId, role: "director" },
				orderBy: [{ tick: "desc" }, { createdAt: "desc" }],
			});
			if (latestDirectorTurn) {
				await transaction.turnRow.update({
					where: { id: latestDirectorTurn.id },
					data: {
						resultJson: serializeJson(result),
						status: result.status,
						statWarnings: result.statWarnings,
					},
				});
			}
		});
	}

	/** Loads every pinned fact for a narrative session. */
	async loadFacts(sessionId: string): Promise<PinnedFact[]> {
		const rows = await this.#prisma.pinnedFactRow.findMany({
			where: { sessionId },
			orderBy: { factId: "asc" },
		});
		return rows.map(mapFact);
	}

	/** Loads continuity events oldest-first for prompt construction. */
	async loadLedger(sessionId: string): Promise<LedgerEntry[]> {
		const rows = await this.#prisma.ledgerEntryRow.findMany({
			where: { sessionId },
			orderBy: [{ timestampTick: "asc" }, { id: "asc" }],
		});
		return rows.map(mapLedgerEntry);
	}

	/** Loads retained player/director turns oldest-first. */
	async loadTurns(sessionId: string): Promise<TurnPayload[]> {
		const rows = await this.#prisma.turnRow.findMany({
			where: { sessionId },
			orderBy: [{ tick: "asc" }, { createdAt: "asc" }, { id: "asc" }],
		});
		return rows.map((row) => ({
			role: row.role === "director" ? "director" : "player",
			content: row.content,
			tick: row.tick,
			tokenEstimate: row.tokenEstimate,
		}));
	}

	/** Loads persisted dynamic-event cooldown readiness values. */
	async loadEventCooldowns(sessionId: string): Promise<NarrativeCooldownState[]> {
		return this.#prisma.eventCooldownRow.findMany({
			where: { sessionId },
			orderBy: { eventId: "asc" },
			select: { eventId: true, readyAtSeconds: true },
		});
	}

	/**
	 * Runs writes and a version increment in one Prisma transaction.
	 * @param id Session ID.
	 * @param expectedVersion Version observed before the model call.
	 * @param operation Writes to execute against this transaction.
	 * @returns Operation result after the transaction commits.
	 * @throws StaleStateError if the session version no longer matches.
	 */
	withVersion<Result>(
		id: string,
		expectedVersion: number,
		operation: (transaction: NarrativeWriteTransaction) => Promise<Result>,
	): Promise<Result> {
		return this.#prisma.$transaction(async (transaction) => {
			const session = await transaction.narrativeSession.findUnique({ where: { id } });
			if (!session) {
				throw new Error("Narrative session was not found");
			}
			if (session.ledgerVersion !== expectedVersion) {
				throw new StaleStateError();
			}
			const result = await operation(this.#createWriter(transaction));
			const versionUpdate = await transaction.narrativeSession.updateMany({
				where: { id, ledgerVersion: expectedVersion },
				data: { ledgerVersion: { increment: 1 } },
			});
			if (versionUpdate.count !== 1) {
				throw new StaleStateError();
			}
			return result;
		});
	}

	/** Creates the mutation adapter scoped to one Prisma transaction. */
	#createWriter(transaction: Prisma.TransactionClient): NarrativeWriteTransaction {
		return {
			pinFacts: async (sessionId, facts) => {
				for (const fact of facts) {
					await transaction.pinnedFactRow.upsert({
						where: { sessionId_factId: { sessionId, factId: fact.id } },
						create: {
							sessionId,
							factId: fact.id,
							what: fact.what,
							who: fact.who,
							whenLabel: fact.when,
							whereLabel: fact.where,
							why: fact.why,
							priorityWeight: fact.priorityWeight,
							permanent: fact.permanent,
							createdTick: fact.createdTick,
						supersedesId: fact.supersedesId ?? null,
						},
						update: {
							what: fact.what,
							who: fact.who,
							whenLabel: fact.when,
							whereLabel: fact.where,
							why: fact.why,
							priorityWeight: fact.priorityWeight,
							permanent: fact.permanent,
							createdTick: fact.createdTick,
							supersedesId: fact.supersedesId ?? fact.id,
						},
					});
				}
			},
			resolveFacts: async (sessionId, factIds) => {
				if (factIds.length > 0) {
					await transaction.pinnedFactRow.deleteMany({
						where: { sessionId, factId: { in: factIds } },
					});
				}
			},
			addLedgerEntry: async (sessionId, entry) => {
				await transaction.ledgerEntryRow.create({
					data: {
						sessionId,
						timestampTick: entry.timestampTick,
						summary: entry.summary,
						involvedEntities: entry.involvedEntities,					sourceFactIds: entry.sourceFactIds,						confidence: entry.confidence,
					},
				});
			},
			appendTurns: async (sessionId, turns) => {
				for (const turn of turns) {
					await transaction.turnRow.create({
						data: {
							sessionId,
							role: turn.role,
							content: turn.content,
							tick: turn.tick,
							tokenEstimate: turn.tokenEstimate,
						},
					});
				}
			},
			applyStatChanges: async (sessionId, changes) => {
				const session = await transaction.narrativeSession.findUniqueOrThrow({
					where: { id: sessionId },
					select: { worldStateJson: true },
				});
				const worldState = readJsonRecord(session.worldStateJson);
				for (const change of changes) {
					worldState[change.stat] = change.value;
				}
				const sessionUpdate: Prisma.NarrativeSessionUpdateInput = {
					worldStateJson: serializeJson(worldState),
				};
				for (const change of changes) {
					if (change.stat === "level") {
						if (!Number.isSafeInteger(change.value)) {
							throw new RangeError("level must be persisted as a safe integer");
						}
						sessionUpdate.level = change.value;
					}
					if (change.stat === "notoriety") {
						if (!Number.isSafeInteger(change.value)) {
							throw new RangeError("notoriety must be persisted as a safe integer");
						}
						sessionUpdate.notoriety = change.value;
					}
				}
				await transaction.narrativeSession.update({
					where: { id: sessionId },
					data: sessionUpdate,
				});
			},
			saveTurnResult: async (sessionId, result) => {
				const latestDirectorTurn = await transaction.turnRow.findFirst({
					where: { sessionId, role: "director" },
					orderBy: [{ tick: "desc" }, { createdAt: "desc" }],
				});
				if (latestDirectorTurn) {
					await transaction.turnRow.update({
						where: { id: latestDirectorTurn.id },
						data: {
							resultJson: serializeJson(result),
							status: result.status,
							statWarnings: result.statWarnings,
						},
					});
				}
			},
			savePacingState: async (sessionId, pacing) => {
				await transaction.narrativeSession.update({
					where: { id: sessionId },
					data: { pacingState: toPrismaJson(pacing) },
				});
			},
			saveEventCooldown: async (sessionId, event, readyAtSeconds) => {
				await transaction.eventCooldownRow.upsert({
					where: { sessionId_eventId: { sessionId, eventId: event.id } },
					create: { sessionId, eventId: event.id, readyAtSeconds },
					update: { readyAtSeconds },
				});
			},
			saveGlobalEventCooldown: async (sessionId, readyAtSeconds) => {
				await transaction.narrativeSession.update({
					where: { id: sessionId },
					data: { nextEventEligibleAtSeconds: readyAtSeconds },
				});
			},
		};
	}
}