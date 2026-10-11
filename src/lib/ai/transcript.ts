/** Parses model output into narrator and named NPC transcript segments. */

export type TranscriptSegment = {
	role: "ai" | "npc";
	content: string;
	speakerName?: string;
};

const npcOpenMarker = "[[NPC_DIALOGUE:";
const npcCloseMarker = "[[/NPC_DIALOGUE]]";
const npcDialoguePattern = /\[\[NPC_DIALOGUE:\s*([^\]\r\n]+)\]\]([\s\S]*?)\[\[\/NPC_DIALOGUE\]\]/g;
const npcMarkerTokenPattern = /\[\[NPC_DIALOGUE:\s*[^\]\r\n]+\]\]|\[\[\/NPC_DIALOGUE\]\]/g;
const readableNpcMarkerPattern = /\[NPC\s+Dialogue:\s*([^\]\r\n]+)\]\s*|^NPC\s+([^:\r\n]+):\s*/gim;
const dialogueQuotePattern = /"([^"\r\n]+)"|“([^”\r\n]+)”/g;
const speechVerbs = "says?|said|asks?|asked|replies?|responds?|whispers?|shouts?|calls?|answers?|adds?|continues?|remarks?|murmurs?|rumbles?|rasps?|grunts?|states?|cries?|yells?|mutters?|declares?|echoes?|laughs?|chuckles?|repeats?|repeated";
const actionVerbs = "steps?|moves?|walks?|turns?|leans?|reaches?|raises?|lowers?|looks?|glances?|nods?|smiles?|frowns?|gestures?|points?|approaches?|enters?|sits?|stands?|opens?|places?|gives?";
const properNamePattern = "[\\p{Lu}][\\p{L}\\p{M}'’.-]*(?:\\s+[\\p{Lu}][\\p{L}\\p{M}'’.-]*){0,2}";
const describedSpeakerPattern = "(?:the|a)\\s+[\\p{L}\\p{M}'’.-]+(?:\\s+[\\p{L}\\p{M}'’.-]+){0,2}";
const pronounSpeakerPattern = /^(?:(?:i|you|we|he|she|they)(?:['’](?:m|ll|ve|d|re))?|me|him|her|us|them)$/iu;
const npcRoleNouns = new Set([
	"alchemist", "archmage", "baron", "baroness", "bartender", "blacksmith", "captain", "child", "cleric", "commander",
	"courier", "count", "countess", "dwarf", "duke", "duchess", "elf", "farmer", "general", "guard", "guildmaster",
	"healer", "innkeeper", "knight", "lady", "librarian", "lord", "mage", "man", "mayor", "merchant", "priest",
	"priestess", "queen", "ranger", "sailor", "shopkeeper", "smith", "soldier", "stranger", "tavernkeeper", "trader",
	"watchman", "woman", "wizard",
]);
const nonSpeakerSentenceStarts = new Set([
	"a", "an", "and", "as", "because", "besides", "broke", "but", "for", "he", "her", "here", "i", "if", "it", "l", "later",
	"meanwhile", "she", "so", "that", "the", "then", "there", "they", "this", "those", "though", "to", "we", "when", "while", "with", "you",
	"without",
]);

/** Adds narrator prose while combining adjacent narrator spans. */
function appendNarration(segments: TranscriptSegment[], content: string): void {
	const narration = content.trim().replace(/^[,;.]+\s*/, "");
	if (!narration) {
		return;
	}
	const previous = segments.at(-1);
	if (previous?.role === "ai") {
		previous.content += `\n\n${narration}`;
	} else {
		segments.push({ role: "ai", content: narration });
	}
}

/** Closes malformed NPC blocks before a later NPC marker so speakers cannot swallow one another. */
function recoverInterruptedNpcMarkers(text: string): string {
	const closingInsertions: number[] = [];
	let openContentStart: number | null = null;

	for (const match of text.matchAll(npcMarkerTokenPattern)) {
		const markerStart = match.index ?? 0;
		if (match[0] === npcCloseMarker) {
			openContentStart = null;
			continue;
		}

		if (openContentStart !== null) {
			const paragraph = text.slice(openContentStart, markerStart).search(/\r?\n[ \t]*\r?\n/);
			closingInsertions.push(paragraph < 0 ? markerStart : openContentStart + paragraph);
		}
		openContentStart = markerStart + match[0].length;
	}

	if (openContentStart !== null) {
		closingInsertions.push(text.length);
	}

	let recovered = text;
	for (const insertion of closingInsertions.sort((left, right) => right - left)) {
		recovered = `${recovered.slice(0, insertion)}${npcCloseMarker}${recovered.slice(insertion)}`;
	}
	return recovered;
}

/** Infers a quoted speaker from nearby attribution while excluding player names. */
/**
 * Finds the most recently mentioned established NPC in nearby transcript text.
 * @param before Prose preceding an inferred dialogue line.
 * @param knownNpcNames Previously identified campaign NPC names.
 * @param playerCharacterNames Player names that must not be returned as NPCs.
 * @returns The closest known NPC name within the context window, if any.
 */
function findRecentNpcName(before: string, knownNpcNames: string[], playerCharacterNames: Set<string>): string | null {
	const normalizedText = before.toLocaleLowerCase();
	let nearestName: string | null = null;
	let nearestIndex = -1;
	for (const name of knownNpcNames) {
		const normalizedName = name.trim().toLocaleLowerCase();
		if (!normalizedName || playerCharacterNames.has(normalizedName)) {
			continue;
		}
		const index = normalizedText.lastIndexOf(normalizedName);
		if (index > nearestIndex && before.length - index <= 1000) {
			nearestName = name.trim();
			nearestIndex = index;
		}
	}
	return nearestName;
}

/** Rejects placeholder, connective, and truncated labels as NPC names. */
export function isValidNpcSpeakerName(name: string): boolean {
	const normalized = name.trim().toLocaleLowerCase();
	const firstWord = normalized.split(/\s+/)[0] ?? "";
	return normalized.length > 2
		&& !/^(?:you|player|player character)$/i.test(normalized)
		&& !pronounSpeakerPattern.test(firstWord)
		&& !nonSpeakerSentenceStarts.has(firstWord);
}

/** Persisted chat row shape needed for display-time speaker repair. */
export interface StoredTranscriptMessage {
	id: string;
	role: string;
	content: string;
	speakerName?: string | null;
	senderUserId?: string | null;
	timestamp: string;
}

/** Supported roles emitted by transcript normalization for UI and narration consumers. */
export type NormalizedTranscriptRole = "user" | "ai" | "npc" | "system";

/** Persisted message shape with a validated transcript role. */
export type NormalizedStoredTranscriptMessage = Omit<StoredTranscriptMessage, "role"> & {
	role: NormalizedTranscriptRole;
};

const recentTranscriptContextRowLimit = 24;

/**
 * Selects a recent transcript suffix without detaching its first response from the action that prompted it.
 * @param messages Complete campaign transcript ordered oldest first.
 * @returns A suffix of at least 24 rows, expanded when needed to include the first response's action.
 */
export function selectRecentTranscriptContext(
	messages: readonly NormalizedStoredTranscriptMessage[],
): NormalizedStoredTranscriptMessage[] {
	if (messages.length <= recentTranscriptContextRowLimit) {
		return [...messages];
	}

	let startIndex = messages.length - recentTranscriptContextRowLimit;
	if (messages[startIndex].role === "ai" || messages[startIndex].role === "npc") {
		while (startIndex > 0 && (messages[startIndex - 1].role === "ai" || messages[startIndex - 1].role === "npc")) {
			startIndex -= 1;
		}
		if (startIndex > 0 && (messages[startIndex - 1].role === "user" || messages[startIndex - 1].role === "system")) {
			startIndex -= 1;
		}
	}

	return messages.slice(startIndex);
}

/**
 * Selects one player's latest action and its complete AI/NPC response for reconnect display.
 * @param messages Complete campaign transcript ordered oldest first.
 * @param userId Authenticated player whose recent exchange should be visible.
 * @returns The latest owned action and its following AI/NPC messages; legacy unowned rows are used as fallback.
 * @sideEffects None; does not mutate stored history.
 */
export function selectRecentPlayerConversation(
	messages: readonly StoredTranscriptMessage[],
	userId: string,
): StoredTranscriptMessage[] {
	const isPlayerAction = (message: StoredTranscriptMessage) => message.role === "user" || message.role === "system";
	let actionIndex = -1;
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		if (isPlayerAction(messages[index]) && messages[index].senderUserId === userId) {
			actionIndex = index;
			break;
		}
	}

	if (actionIndex < 0) {
		for (let index = messages.length - 1; index >= 0; index -= 1) {
			if (isPlayerAction(messages[index]) && !messages[index].senderUserId) {
				actionIndex = index;
				break;
			}
		}
	}

	if (actionIndex >= 0) {
		let endIndex = messages.length;
		for (let index = actionIndex + 1; index < messages.length; index += 1) {
			if (isPlayerAction(messages[index])) {
				endIndex = index;
				break;
			}
		}
		return messages.slice(actionIndex, endIndex).filter((message, index) =>
			index === 0 || message.role === "ai" || message.role === "npc",
		);
	}

	let responseEnd = -1;
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		if (messages[index].role === "ai" || messages[index].role === "npc") {
			responseEnd = index + 1;
			break;
		}
	}
	if (responseEnd < 0) {
		return [];
	}

	let responseStart = responseEnd - 1;
	while (responseStart > 0 && (messages[responseStart - 1].role === "ai" || messages[responseStart - 1].role === "npc")) {
		responseStart -= 1;
	}
	return messages.slice(responseStart, responseEnd);
}

/**
 * Repairs legacy NPC rows with pronoun labels without mutating stored campaign history.
 * @param messages Campaign transcript ordered oldest first.
 * @param playerCharacterNames Names that identify echoed player text.
 * @returns Defensive transcript copies with invalid NPC labels reassigned or merged into narrator messages.
 */
export function normalizeStoredTranscriptMessages(
	messages: readonly StoredTranscriptMessage[],
	playerCharacterNames: readonly string[] = [],
): NormalizedStoredTranscriptMessage[] {
	const normalized: NormalizedStoredTranscriptMessage[] = [];
	const knownPlayers = new Set(playerCharacterNames.map((name) => name.trim().toLocaleLowerCase()));
	let lastKnownNpcSpeaker: string | null = null;

	for (const message of messages) {
		if (message.role !== "npc") {
			const role: NormalizedTranscriptRole = message.role === "user"
				|| message.role === "ai"
				|| message.role === "system"
				? message.role
				: "system";
			normalized.push({ ...message, role });
			continue;
		}

		const speakerName = message.speakerName?.trim() ?? "";
		const normalizedSpeaker = speakerName.toLocaleLowerCase();
		const isPlayerEcho = normalizedSpeaker === "you" || knownPlayers.has(normalizedSpeaker);
		if (isPlayerEcho) {
			const content = message.content.trim();
			const previous = normalized.at(-1);
			if (previous?.role === "ai" && /\bYou say,?\s*$/i.test(previous.content)) {
				previous.content = `${previous.content.replace(/\bYou say,?\s*$/i, "You say,").trimEnd()} ${content}`.trim();
			} else if (content) {
				normalized.push({
					...message,
					role: "ai",
					speakerName: null,
					content: /^You say,/i.test(content) ? content : `You say, ${content}`,
				});
			}
			continue;
		}

		if (isValidNpcSpeakerName(speakerName)) {
			lastKnownNpcSpeaker = speakerName;
			normalized.push({ ...message, role: "npc", speakerName });
		} else if (lastKnownNpcSpeaker) {
			normalized.push({ ...message, role: "npc", speakerName: lastKnownNpcSpeaker });
		} else {
			normalized.push({ ...message, role: "ai", speakerName: null });
		}
	}

	return normalized;
}

/** Resolves a marker label unless it resembles narration rather than a character. */
function resolveMarkerSpeaker(
	name: string,
	before: string,
	playerCharacterNames: Set<string>,
	knownNpcNames: string[],
	previousNpcSpeaker: string | null,
): string | null {
	const knownName = knownNpcNames.find((known) => known.toLocaleLowerCase() === name.trim().toLocaleLowerCase());
	if (knownName) {
		return knownName;
	}
	if (isValidNpcSpeakerName(name)) {
		return name.replace(/\b\p{L}/gu, (letter) => letter.toLocaleUpperCase());
	}
	return inferNarrativeSubject(before, knownNpcNames, playerCharacterNames)
		?? findRecentNpcName(before, knownNpcNames, playerCharacterNames)
		?? previousNpcSpeaker;
}

/**
 * Tracks named sentence subjects through pronoun-led narration.
 * @param before Prose preceding the dialogue attribution.
 * @param knownNpcNames NPCs already established in this campaign.
 * @param playerCharacterNames Player characters excluded from NPC attribution.
 * @returns The current named subject when the prose provides one.
 */
function inferNarrativeSubject(before: string, knownNpcNames: string[], playerCharacterNames: Set<string>): string | null {
	const sentences = before.match(/[^.!?]+(?:[.!?]+|$)/g) ?? [before];
	let subject: string | null = null;

	for (const sentence of sentences) {
		const trimmedSentence = sentence.trim();
		if (/^["'“”]/u.test(trimmedSentence)) {
			continue;
		}
		const start = trimmedSentence.replace(/^[\s([{]+/, "");
		const knownName = knownNpcNames.find((name) => {
			const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			return new RegExp(`^${escapedName}(?:\\b|['’])`, "i").test(start);
		});
		if (knownName) {
			subject = knownName;
			continue;
		}

		const candidate = start.match(new RegExp(`^(${properNamePattern})\\b`, "u"))?.[1]?.trim();
		if (!candidate || nonSpeakerSentenceStarts.has(candidate.split(/\s+/)[0].toLocaleLowerCase())) {
			continue;
		}
		if (!playerCharacterNames.has(candidate.toLocaleLowerCase())) {
			subject = candidate;
		}
	}

	return subject;
}

/**
 * Resolves an NPC speaker from speech attribution, known names, or dialogue continuity.
 * @param before Prose immediately preceding quoted dialogue.
 * @param after Prose immediately following quoted dialogue.
 * @param playerCharacterNames Player character names excluded from NPC matching.
 * @param previousNpcSpeaker Last NPC identified in this response.
 * @param knownNpcNames NPC names established earlier in the campaign.
 * @returns The inferred speaker name, or null when attribution is ambiguous.
 */
function inferNpcSpeaker(
	before: string,
	after: string,
	playerCharacterNames: Set<string>,
	previousNpcSpeaker: string | null,
	knownNpcNames: string[],
): string | null {
	const recentNpcName = findRecentNpcName(before, knownNpcNames, playerCharacterNames);
	const narrativeSubject = inferNarrativeSubject(before, knownNpcNames, playerCharacterNames);
	const afterPattern = new RegExp(`^\\s*,?\\s*(${describedSpeakerPattern}|${properNamePattern})\\s+(?:${speechVerbs})\\b`, "iu");
	const beforeSpeechPattern = new RegExp(`(?:^|[.!?]\\s+|\\n)(${describedSpeakerPattern}|${properNamePattern})\\s+(?:${speechVerbs})\\b[^.!?]*[.!?]?\\s*$`, "u");
	const beforeActionPattern = new RegExp(`(?:^|[.!?]\\s+|\\n)(${describedSpeakerPattern}|${properNamePattern})\\s+(?:${actionVerbs})\\b[^.!?]*[.!?]\\s*$`, "u");
	const attributedSpeaker = after.slice(0, 100).match(afterPattern)?.[1]?.trim()
		?? before.slice(-220).match(beforeSpeechPattern)?.[1]?.trim()
		?? before.slice(-280).match(beforeActionPattern)?.[1]?.trim();
	if (!attributedSpeaker) {
		return previousNpcSpeaker;
	}
	if (/^(?:he|she|they)$/i.test(attributedSpeaker)) {
		if (narrativeSubject || recentNpcName) {
			return narrativeSubject ?? recentNpcName;
		}
		const recentDescription = before.slice(-360).match(/\b(?:the|a)\s+((?:[\p{L}\p{M}'’.-]+\s+){0,2}(?:dwarf|dwarven blacksmith|blacksmith|guard|merchant|wizard|mage|knight|soldier|courier))[^.!?]*[.!?]\s+(?:he|she|they)\s+(?:says?|said|asks?|asked|replies?|responds?|whispers?|shouts?|calls?|answers?|adds?|continues?|remarks?|murmurs?|grunts?|states?|cries?|yells?|mutters?|declares?)\b/iu);
		if (recentDescription) {
			const description = recentDescription[1].trim().toLocaleLowerCase();
			return description.includes("dwarf") || description.includes("blacksmith") ? "Dwarf" : description.replace(/\b\p{L}/gu, (letter) => letter.toLocaleUpperCase());
		}
		return previousNpcSpeaker;
	}
	const normalized = attributedSpeaker.replace(/^(?:the|a)\s+/i, "").replace(/\b\p{L}/gu, (letter) => letter.toLocaleUpperCase());
	const hasArticle = /^(?:the|a)\s+/i.test(attributedSpeaker);
	if (hasArticle && !npcRoleNouns.has(normalized.toLocaleLowerCase().split(/\s+/).at(-1) ?? "")) {
		return null;
	}
	if (!hasArticle && !/^\p{Lu}/u.test(attributedSpeaker)) {
		return null;
	}
	if (playerCharacterNames.has(normalized.toLocaleLowerCase())) {
		return null;
	}
	return hasArticle ? narrativeSubject ?? recentNpcName ?? normalized : normalized;
}

/** Infers a saved NPC message's speaker from adjacent narrator attribution. */
export function inferAttributedNpcSpeaker(
	before: string,
	after: string,
	playerCharacterNames: string[] = [],
	knownNpcNames: string[] = [],
): string | null {
	const knownPlayers = new Set(playerCharacterNames.map((name) => name.trim().toLocaleLowerCase()));
	return inferNpcSpeaker(before, after, knownPlayers, null, knownNpcNames)
		?? inferNarrativeSubject(before, knownNpcNames, knownPlayers)
		?? findRecentNpcName(before, knownNpcNames, knownPlayers);
}

/** Appends echoed player speech to the narrator bubble instead of creating a player-speaker bubble. */
function appendPlayerEcho(segments: TranscriptSegment[], content: string): void {
	const dialogue = content.trim();
	if (!dialogue) {
		return;
	}
	const echoedSpeech = `You say, ${dialogue}`;
	const previous = segments.at(-1);
	if (previous?.role === "ai") {
		const narration = previous.content.replace(/\s*You say,\s*$/i, "").trimEnd();
		previous.content = narration ? `${narration} ${echoedSpeech}` : echoedSpeech;
	} else {
		appendNarration(segments, echoedSpeech);
	}
}

/** Splits quoted dialogue only when nearby text identifies its speaker. */
/**
 * Splits speaker-attributed quoted dialogue from narrator text.
 * @param segments Destination transcript segments.
 * @param text Narration and quoted dialogue to inspect.
 * @param playerCharacterNames Player names excluded from NPC attribution.
 * @param knownNpcNames Previously identified NPCs available for pronoun resolution.
 * @param initialNpcSpeaker Speaker context at the start of this text span.
 * @returns The last NPC identified while parsing this span.
 */
function appendAttributedDialogue(
	segments: TranscriptSegment[],
	text: string,
	playerCharacterNames: Set<string>,
	knownNpcNames: string[],
	initialNpcSpeaker: string | null,
): string | null {
	let cursor = 0;
	let previousNpcSpeaker = initialNpcSpeaker;
	for (const match of text.matchAll(dialogueQuotePattern)) {
		const quoteStart = match.index ?? cursor;
		const quoteEnd = quoteStart + match[0].length;
		const afterQuote = text.slice(quoteEnd);
		if (/\bYou say,\s*$/i.test(text.slice(0, quoteStart))) {
			appendNarration(segments, text.slice(cursor, quoteEnd));
			cursor = quoteEnd;
			continue;
		}
		const afterAttributionPattern = new RegExp(`^\\s*,?\\s*(?:${describedSpeakerPattern}|${properNamePattern})\\s+(?:${speechVerbs})\\b`, "iu");
		const afterAttribution = afterQuote.match(afterAttributionPattern);
		const speakerName = inferNpcSpeaker(text.slice(0, quoteStart), afterQuote, playerCharacterNames, previousNpcSpeaker, knownNpcNames);
		if (!speakerName) {
			continue;
		}
		appendNarration(segments, text.slice(cursor, quoteStart));
		const rawContent = (match[1] ?? match[2]).trim();
		const content = afterAttribution
			? rawContent.replace(/[,;:]$/, ".")
			: rawContent;
		if (content) {
			segments.push({ role: "npc", speakerName, content });
			previousNpcSpeaker = speakerName;
		}
		cursor = quoteEnd + (afterAttribution?.[0].length ?? 0);
	}
	appendNarration(segments, text.slice(cursor));
	return previousNpcSpeaker;
}

/**
 * Converts readable NPC labels to canonical markers and infers placeholder speakers.
 * @param text Raw model response text.
 * @param playerCharacterNames Known player names used to reject mislabeled echoes.
 * @param knownNpcNames Established campaign NPC names for speaker resolution.
 * @returns Text normalized for the canonical transcript parser.
 */
function normalizeReadableNpcMarkers(
	text: string,
	playerCharacterNames: Set<string>,
	knownNpcNames: string[],
	initialNpcSpeaker: string | null,
): string {
	const matches = [...text.matchAll(readableNpcMarkerPattern)];
	if (matches.length === 0) {
		return text;
	}

	let normalizedText = "";
	let cursor = 0;
	let previousNpcSpeaker: string | null = null;
	for (const [index, match] of matches.entries()) {
		const markerStart = match.index ?? cursor;
		const contentStart = markerStart + match[0].length;
		const nextMarkerStart = matches[index + 1]?.index ?? text.length;
		const paragraphBreak = text.slice(contentStart, nextMarkerStart).search(/(?:\r?\n){2,}/);
		const contentEnd = paragraphBreak < 0 ? nextMarkerStart : contentStart + paragraphBreak;
		const speakerName = (match[1] ?? match[2]).trim();
		const speakerContext = text.slice(0, markerStart).replace(readableNpcMarkerPattern, "");
		const isPlayerSpeaker = playerCharacterNames.has(speakerName.toLocaleLowerCase())
			|| speakerName.toLocaleLowerCase() === "you";
		const normalizedSpeaker: string = isPlayerSpeaker
			? speakerName
			: resolveMarkerSpeaker(
				speakerName,
				speakerContext,
				playerCharacterNames,
				knownNpcNames,
				previousNpcSpeaker ?? initialNpcSpeaker,
			) ?? speakerName;

		normalizedText += text.slice(cursor, markerStart);
		const content = text.slice(contentStart, contentEnd).trim();
		if (content) {
			normalizedText += `[[NPC_DIALOGUE: ${normalizedSpeaker}]]${content}[[/NPC_DIALOGUE]]`;
			if (isValidNpcSpeakerName(normalizedSpeaker)) {
				previousNpcSpeaker = normalizedSpeaker;
			}
		}
		cursor = contentEnd;
	}

	return normalizedText + text.slice(cursor);
}

/**
 * Splits tagged or clearly attributed NPC dialogue from surrounding narration.
 * @param text Raw model output or an in-progress streamed response.
 * @param partial Whether an unfinished marker should be withheld until complete.
 * @param playerCharacterNames Known player names, which are not inferred as NPCs.
 * @param knownNpcNames NPC speakers already established in this campaign.
 * @param initialNpcSpeaker Last established NPC, used only when a model label is not a name.
 * @returns Ordered narrator and NPC speech segments, omitting empty segments.
 */
export function parseTranscriptSegments(
	text: string,
	partial = false,
	playerCharacterNames: string[] = [],
	knownNpcNames: string[] = [],
	initialNpcSpeaker: string | null = null,
): TranscriptSegment[] {
	const segments: TranscriptSegment[] = [];
	const knownPlayerNames = new Set(playerCharacterNames.map((name) => name.trim().toLocaleLowerCase()));
	const npcNames = [...new Set(knownNpcNames.map((name) => name.trim()).filter(Boolean))];
	const sourceText = partial
		? text
		: normalizeReadableNpcMarkers(recoverInterruptedNpcMarkers(text), knownPlayerNames, npcNames, initialNpcSpeaker);
	let cursor = 0;
	let pendingStart = sourceText.length;
	let previousNpcSpeaker: string | null = null;

	for (const match of sourceText.matchAll(npcDialoguePattern)) {
		const markerIndex = match.index ?? cursor;
		const narration = sourceText.slice(cursor, markerIndex);
		if (partial) {
			appendNarration(segments, narration);
		} else {
			previousNpcSpeaker = appendAttributedDialogue(segments, narration, knownPlayerNames, npcNames, previousNpcSpeaker);
		}

		const rawSpeakerName = match[1].trim();
		const content = match[2].trim();
		const speakerContext = sourceText.slice(0, markerIndex);
		const rawIsPlayer = knownPlayerNames.has(rawSpeakerName.trim().toLocaleLowerCase())
			|| rawSpeakerName.trim().toLocaleLowerCase() === "you";
		const playerEchoLeadIn = rawIsPlayer && /\s*You say,\s*$/i.test(speakerContext);
		if (rawIsPlayer) {
			if (playerEchoLeadIn) {
				appendPlayerEcho(segments, content);
			} else {
				appendNarration(segments, content);
			}
			cursor = markerIndex + match[0].length;
			continue;
		}
		const speakerName = resolveMarkerSpeaker(
			rawSpeakerName,
			speakerContext,
			knownPlayerNames,
			npcNames,
			previousNpcSpeaker ?? initialNpcSpeaker,
		);
		if (!speakerName) {
			appendNarration(segments, content);
			cursor = markerIndex + match[0].length;
			continue;
		}
		if (speakerName && content) {
			segments.push({ role: "npc", speakerName, content });
			previousNpcSpeaker = speakerName;
			if (!npcNames.some((name) => name.toLocaleLowerCase() === speakerName.toLocaleLowerCase())) {
				npcNames.push(speakerName);
			}
		}
		cursor = markerIndex + match[0].length;
	}

	if (partial) {
		const openMarkerIndex = sourceText.lastIndexOf(npcOpenMarker);
		const closeMarkerIndex = sourceText.lastIndexOf(npcCloseMarker);
		if (openMarkerIndex > closeMarkerIndex) {
			pendingStart = Math.min(pendingStart, openMarkerIndex);
		} else {
			for (let length = Math.min(npcOpenMarker.length - 1, sourceText.length); length > 0; length -= 1) {
				if (npcOpenMarker.startsWith(sourceText.slice(-length))) {
					pendingStart = sourceText.length - length;
					break;
				}
			}
		}
	}

	const trailingNarration = sourceText.slice(cursor, pendingStart)
		.replace(/\[\[\/?NPC_DIALOGUE(?::[^\]]*)?\]\]/g, "");
	if (partial) {
		appendNarration(segments, trailingNarration);
	} else {
		appendAttributedDialogue(segments, trailingNarration, knownPlayerNames, npcNames, previousNpcSpeaker);
	}

	return segments;
}