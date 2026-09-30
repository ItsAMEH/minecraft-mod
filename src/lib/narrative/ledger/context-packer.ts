// src/lib/narrative/ledger/context-packer.ts
/**
 * Stage 2 assumptions: the system prompt text is supplied by the caller and represented here by its token count; the final player payload in `buffer` is the current input.
 * Complete history and turn payloads are retained as whole lines or cause a budget error; text is never truncated.
 */

import {
	ContextBudgetExceededError,
	serializePinnedFact,
	type LedgerEntry,
	type PinnedFact,
	type TurnPayload,
} from "@/lib/narrative/domain/types";
import type { RetrievedDoc } from "@/lib/narrative/retrieval/query";
import type { TokenCounter } from "@/lib/narrative/retrieval/tokenizer";

/** Output from deterministic context assembly. */
export interface PackedContext {
	text: string;
	estimatedTokens: number;
	includedIds: string[];
	droppedIds: string[];
	mandatoryOverflow: boolean;
}

/** Arguments controlling context content and token budget. */
export interface PackContextArgs {
	coreFacts: PinnedFact[];
	candidates: RetrievedDoc[];
	history: LedgerEntry[];
	buffer: TurnPayload[];
	maxTokenEstimate: number;
	reservedOutputTokens: number;
	systemPromptTokens: number;
	currentInput?: string;
	counter: TokenCounter;
}

/** Formats a ledger event as one stable milestone line. */
function formatLedgerEntry(entry: LedgerEntry): string {
	const entities = [...entry.involvedEntities].sort(compareStrings).join(",");
	const sourceFactIds = [...entry.sourceFactIds].sort(compareStrings).join(",");
	return `[LEDGER @${entry.timestampTick}] ${entry.summary} | ENTITIES: ${entities} | FACTS: ${sourceFactIds} | CONFIDENCE: ${entry.confidence}`;
}

/** Formats a complete turn while preserving its content verbatim. */
function formatTurnPayload(payload: TurnPayload): string {
	return `[${payload.role.toUpperCase()} @${payload.tick}]\n${payload.content}`;
}

/** Compares strings by code unit for deterministic context ordering. */
function compareStrings(a: string, b: string): number {
	if (a < b) {
		return -1;
	}
	if (a > b) {
		return 1;
	}
	return 0;
}

/** Counts context and rejects invalid TokenCounter implementations. */
function countTokens(counter: TokenCounter, text: string): number {
	const count = counter.count(text);
	if (!Number.isFinite(count) || count < 0) {
		throw new RangeError("TokenCounter must return a finite non-negative count");
	}
	return count;
}

/** Renders all context sections in the required assembly order. */
function renderContext(
	coreFacts: PinnedFact[],
	candidates: RetrievedDoc[],
	history: LedgerEntry[],
	activeBuffer: TurnPayload[],
	currentInput: string | undefined,
): string {
	const sections = [
		"[SYSTEM]",
		"[CORE FACTS]",
		...coreFacts.map(serializePinnedFact),
		"[RETRIEVED EVIDENCE]",
		...candidates.map((candidate) => `[EVIDENCE: ${candidate.id}]\n${candidate.text}`),
		"[LEDGER MILESTONES]",
		...history.map(formatLedgerEntry),
		"[ACTIVE BUFFER]",
		...activeBuffer.map(formatTurnPayload),
		"[CURRENT INPUT]",
		...(currentInput === undefined ? [] : [currentInput]),
	];
	return sections.join("\n");
}

/**
 * Packs whole context records in fixed section order without exceeding the token budget.
 * @param args Facts, evidence, continuity content, limits, and token counter.
 * @returns Packed text, estimated prompt-token total, and inclusion/drop metadata.
 * @throws ContextBudgetExceededError when mandatory context or the required section scaffold cannot fit.
 * @throws RangeError when budgets or tokenizer output are invalid.
 */
export function packContext(args: PackContextArgs): PackedContext {
	const {
		coreFacts,
		candidates,
		history,
		buffer,
		maxTokenEstimate,
		reservedOutputTokens,
		systemPromptTokens,
		currentInput: suppliedCurrentInput,
		counter,
	} = args;
	for (const [label, value] of [
		["maxTokenEstimate", maxTokenEstimate],
		["reservedOutputTokens", reservedOutputTokens],
		["systemPromptTokens", systemPromptTokens],
	] as const) {
		if (!Number.isFinite(value) || value < 0) {
			throw new RangeError(`${label} must be finite and non-negative`);
		}
	}
	const budget = maxTokenEstimate - reservedOutputTokens - systemPromptTokens;

	const trailingPayload = buffer[buffer.length - 1];
	const currentInput =
		suppliedCurrentInput ??
		(trailingPayload?.role === "player" ? trailingPayload.content : undefined);
	const hasExplicitCurrentInput = suppliedCurrentInput !== undefined;
	const activeBuffer =
		hasExplicitCurrentInput || currentInput === undefined ? [...buffer] : buffer.slice(0, -1);
	const permanentFacts = coreFacts.filter((fact) => fact.permanent);
	const keptCoreFacts = [...coreFacts];
	const droppedIds: string[] = [];
	let mandatoryOverflow = false;

	const renderBase = (facts: PinnedFact[]): string =>
		renderContext(facts, [], history, activeBuffer, currentInput);
	const countBase = (facts: PinnedFact[]): number => countTokens(counter, renderBase(facts));

	if (countBase(keptCoreFacts) > budget) {
		mandatoryOverflow = true;
		const removableFacts = coreFacts
			.filter((fact) => !fact.permanent)
			.sort((a, b) => {
				if (a.priorityWeight !== b.priorityWeight) {
					return a.priorityWeight - b.priorityWeight;
				}
				return compareStrings(a.id, b.id);
			});

		for (const fact of removableFacts) {
			const factIndex = keptCoreFacts.findIndex((coreFact) => coreFact.id === fact.id);
			if (factIndex >= 0) {
				keptCoreFacts.splice(factIndex, 1);
				droppedIds.push(fact.id);
			}
			if (countBase(keptCoreFacts) <= budget) {
				break;
			}
		}
	}

	if (countBase(keptCoreFacts) > budget) {
		const permanentOnlyText = renderBase(permanentFacts);
		const permanentOnlyCount = countTokens(counter, permanentOnlyText);
		throw new ContextBudgetExceededError(
			`Mandatory context requires ${permanentOnlyCount} tokens but the available budget is ${budget}`,
		);
	}

	const includedCandidates: RetrievedDoc[] = [];
	for (const candidate of candidates) {
		const trialCandidates = [...includedCandidates, candidate];
		const trialText = renderContext(
			keptCoreFacts,
			trialCandidates,
			history,
			activeBuffer,
			currentInput,
		);
		if (countTokens(counter, trialText) <= budget) {
			includedCandidates.push(candidate);
		} else {
			droppedIds.push(candidate.id);
		}
	}

	const text = renderContext(
		keptCoreFacts,
		includedCandidates,
		history,
		activeBuffer,
		currentInput,
	);
	const contextTokens = countTokens(counter, text);
	if (contextTokens > maxTokenEstimate) {
		throw new Error("Context packer invariant failed: packed text exceeds maxTokenEstimate");
	}
	if (contextTokens > budget) {
		throw new ContextBudgetExceededError(
			`Required context requires ${contextTokens} tokens but the available budget is ${budget}`,
		);
	}

	return {
		text,
		estimatedTokens: systemPromptTokens + contextTokens,
		includedIds: [
			...keptCoreFacts.map((fact) => fact.id),
			...includedCandidates.map((candidate) => candidate.id),
		],
		droppedIds,
		mandatoryOverflow,
	};
}