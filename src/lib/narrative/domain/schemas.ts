// src/lib/narrative/domain/schemas.ts
/**
 * Stage 1 assumptions: HTTP turns contain inputType, content, and campaign tick; confidence is unitless on [0, 1].
 * Fixed model and request objects reject unknown keys; dynamic stat/world-state keys are represented by records.
 */

import { z } from "zod";

/** Campaign ticks are non-negative integer steps. */
const campaignTickSchema = z.number().int().nonnegative();
/** Stable identifiers used for pinned facts and fact references. */
const factIdSchema = z.string().regex(/^[A-Z0-9_]+$/);

/** Validates a pinned fact returned by the narrative model. */
export const pinnedFactSchema = z
	.object({
		id: factIdSchema,
		what: z.string(),
		who: z.array(z.string()),
		when: z.string(),
		where: z.string(),
		why: z.string(),
		priorityWeight: z.number().int().min(1).max(100),
		permanent: z.boolean(),
		createdTick: campaignTickSchema,
		supersedesId: factIdSchema.optional(),
	})
	.strict();

/** Validates one summarized continuity ledger entry. */
export const continuumLedgerEntrySchema = z
	.object({
		timestampTick: campaignTickSchema,
		summary: z.string().max(240),
		involvedEntities: z.array(z.string()),
		sourceFactIds: z.array(factIdSchema),
		confidence: z.number().min(0).max(1),
	})
	.strict();

/** Validates one proposed mechanic operation from the referee model. */
const statChangeSchema = z
	.object({
		stat: z.string().min(1),
		op: z.enum(["NONE", "ADD", "SET", "CLAMP"]),
		value: z.number(),
		min: z.number(),
		max: z.number(),
	})
	.strict()
	.refine((change) => change.min <= change.max, {
		message: "min must not exceed max",
		path: ["max"],
	});

/** Validates the referee's mechanics and consequence response. */
export const refereeResponseSchema = z
	.object({
		actionValid: z.boolean(),
		statChanges: z.record(z.string().min(1), statChangeSchema),
		consequence: z.string(),
		newPinnedFacts: z.array(pinnedFactSchema),
		resolvedFactIds: z.array(factIdSchema),
	})
	.strict();

/** Validates the storyteller's prose and dynamic world-state response. */
export const storytellerResponseSchema = z
	.object({
		narrativeText: z.string(),
		worldStateChanges: z.record(z.string().min(1), z.unknown()),
		newPinnedFacts: z.array(pinnedFactSchema),
		resolvedFactIds: z.array(factIdSchema),
	})
	.strict();

/** Validates an untrusted player turn HTTP body; unknown request keys are rejected. */
export const turnRequestSchema = z
	.object({
		sessionId: z.string().trim().min(1),
		inputType: z.enum(["WRITTEN_NARRATIVE", "SELECTION_CHOICE"]),
		content: z.string().trim().min(1),
		tick: campaignTickSchema,
		/** Optional caller-supplied scene state; omitted turns fall back to safe route defaults. */
		context: z
			.object({
				tickSeconds: z.number().positive(),
				rawTension: z.number().min(0).max(1),
				entities: z.array(z.string()),
				location: z.string().trim().min(1),
				timePhase: z.string().trim().min(1),
				tags: z.array(z.string()),
			})
			.strict()
			.optional(),
	})
	.strict();