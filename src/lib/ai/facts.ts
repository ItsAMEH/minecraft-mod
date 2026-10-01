/** Extracts and validates the Dungeon Master's structured fact-ledger payload. */

export type ParsedFact = {
	what: string;
	who: string[];
	whenLabel: string;
	whereLabel: string;
	why: string;
	permanent: boolean;
};

export type ParsedFactLedger = {
	narrative: string;
	newFacts: ParsedFact[];
	resolvedFactIds: string[];
};

const factLedgerBlockPattern = /```pinned-facts-json\s*([\s\S]*?)```/i;
const maxFactsPerTurn = 10;
const maxFactFieldLength = 300;
const maxWhoEntries = 10;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Trims and bounds one fact's free-text field length. */
function boundedText(value: unknown): string | null {
	if (typeof value !== "string") {
		return null;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed.slice(0, maxFactFieldLength) : null;
}

function parseWho(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value
		.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
		.slice(0, maxWhoEntries)
		.map((entry) => entry.trim().slice(0, 100));
}

function parseFact(value: unknown): ParsedFact | null {
	if (!isRecord(value)) {
		return null;
	}
	const what = boundedText(value.what);
	const whenLabel = boundedText(value.when);
	const whereLabel = boundedText(value.where);
	const why = boundedText(value.why);
	if (!what || !whenLabel || !whereLabel || !why) {
		return null;
	}
	return {
		what,
		who: parseWho(value.who),
		whenLabel,
		whereLabel,
		why,
		permanent: value.permanent === true,
	};
}

function parseResolvedFactIds(value: unknown): string[] {
	if (!Array.isArray(value)) {
		return [];
	}
	return value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
}

/**
 * Removes one fenced pinned-facts-json block and returns its validated facts.
 * @param response Complete Dungeon Master response, already stripped of other structured blocks.
 * @returns Narrative without the machine payload, along with validated new and resolved facts.
 */
export function parseFactLedger(response: string): ParsedFactLedger {
	const match = response.match(factLedgerBlockPattern);
	if (!match) {
		return { narrative: response.trim(), newFacts: [], resolvedFactIds: [] };
	}

	let newFacts: ParsedFact[] = [];
	let resolvedFactIds: string[] = [];
	try {
		const payload: unknown = JSON.parse(match[1]);
		if (isRecord(payload)) {
			if (Array.isArray(payload.newFacts)) {
				newFacts = payload.newFacts
					.slice(0, maxFactsPerTurn)
					.map(parseFact)
					.filter((fact): fact is ParsedFact => fact !== null);
			}
			resolvedFactIds = parseResolvedFactIds(payload.resolvedFactIds);
		}
	} catch {
		newFacts = [];
		resolvedFactIds = [];
	}

	return { narrative: response.replace(match[0], "").trim(), newFacts, resolvedFactIds };
}
