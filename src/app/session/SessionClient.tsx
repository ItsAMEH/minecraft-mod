/** Interactive campaign transcript, chat input, action bar, and character sheet. */
"use client";

import { FormEvent, KeyboardEvent, memo, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import Image from "next/image";
import { toggleInventoryEquipment } from "@/app/actions/inventoryActions";
import ActionBar, { type ActionMessage } from "@/components/ui/ActionBar";
import AccountControls from "@/components/ui/AccountControls";
import GeneratedItemIcon from "@/components/ui/GeneratedItemIcon";
import SkillCheckDice from "@/components/ui/SkillCheckDice";
import {
	calculateArmorClass,
	calculateEffectiveAbilityScore,
	readItemStatModifiers,
} from "@/lib/engine/rules";
import { stripConditionMetadata, stripInventoryLines } from "@/lib/ai/parser";
import type { ParsedCharacterStatusFooter } from "@/lib/ai/parser";
import { inferAttributedNpcSpeaker, isValidNpcSpeakerName, parseTranscriptSegments } from "@/lib/ai/transcript";
import { parseSkillChecks, type SkillCheckResult } from "@/lib/engine/skillChecks";

type SessionMessage = {
	id: string;
	role: "user" | "ai" | "system" | "npc";
	content: string;
	timestamp: string;
	speakerName?: string | null;
};

type TranscriptDisplayEntry = {
	id: string;
	role: SessionMessage["role"];
	content: string;
	speakerName?: string | null;
	playerName: string;
	isCurrentPlayer: boolean;
};

type TranscriptBubbleProps = {
	entry: TranscriptDisplayEntry;
	portraitDataUrl: string | null;
};

type NpcPalette = {
	avatar: string;
	bubble: string;
	name: string;
};

const npcPalettes: NpcPalette[] = [
	{ avatar: "border-emerald-200/50 bg-emerald-300 text-emerald-950", bubble: "border-emerald-300/30 bg-emerald-950/70", name: "text-emerald-300" },
	{ avatar: "border-sky-200/50 bg-sky-300 text-sky-950", bubble: "border-sky-300/30 bg-sky-950/70", name: "text-sky-300" },
	{ avatar: "border-rose-200/50 bg-rose-300 text-rose-950", bubble: "border-rose-300/30 bg-rose-950/70", name: "text-rose-300" },
	{ avatar: "border-violet-200/50 bg-violet-300 text-violet-950", bubble: "border-violet-300/30 bg-violet-950/70", name: "text-violet-300" },
	{ avatar: "border-cyan-200/50 bg-cyan-300 text-cyan-950", bubble: "border-cyan-300/30 bg-cyan-950/70", name: "text-cyan-300" },
	{ avatar: "border-orange-200/50 bg-orange-300 text-orange-950", bubble: "border-orange-300/30 bg-orange-950/70", name: "text-orange-300" },
	{ avatar: "border-lime-200/50 bg-lime-300 text-lime-950", bubble: "border-lime-300/30 bg-lime-950/70", name: "text-lime-300" },
	{ avatar: "border-fuchsia-200/50 bg-fuchsia-300 text-fuchsia-950", bubble: "border-fuchsia-300/30 bg-fuchsia-950/70", name: "text-fuchsia-300" },
];

/** Selects a repeatable visual palette for an NPC name. */
function getNpcPalette(name: string): NpcPalette {
	let hash = 0;
	for (const character of name.toLocaleLowerCase()) {
		hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
	}
	return npcPalettes[hash % npcPalettes.length];
}

/** Returns up to two initials for the NPC avatar badge. */
function getNpcInitials(name: string): string {
	const words = name.trim().split(/\s+/).filter(Boolean);
	const initials = words.length > 1
		? `${words[0][0]}${words.at(-1)?.[0] ?? ""}`
		: name.trim().slice(0, 2);
	return initials.toLocaleUpperCase();
}

/** Renders one preprocessed transcript entry without rerunning markdown on keystrokes. */
const TranscriptBubble = memo(function TranscriptBubble({ entry, portraitDataUrl }: TranscriptBubbleProps) {
	const isUser = entry.role === "user" || entry.role === "system";
	const isPlayer = entry.role === "user";
	const isNpc = entry.role === "npc";
	const speakerName = entry.speakerName?.trim() || "Unknown NPC";
	const npcPalette = isNpc ? getNpcPalette(speakerName) : null;
	const bubbleClass = isUser
		? "text-sm leading-6 rounded-br-sm bg-amber-300 text-slate-950"
		: isNpc
			? `dm-narrative rounded-bl-sm border ${npcPalette?.bubble ?? ""} text-slate-100`
			: "dm-narrative rounded-bl-sm border border-slate-700 bg-slate-900 text-slate-200";

	return (
		<div className={`flex items-end gap-2 ${isUser ? "justify-end" : "justify-start"}`}>
			{isNpc ? <span aria-label={`${speakerName} avatar`} className={`flex size-[34px] shrink-0 items-center justify-center rounded-full border text-[10px] font-bold ${npcPalette?.avatar ?? ""}`}>{getNpcInitials(speakerName)}</span> : !isUser ? <Image src="/dungeon-master.svg" alt="Dungeon Master" width={34} height={34} className="size-[34px] shrink-0 rounded-full border border-amber-200/30" /> : null}
			<article className={`max-w-[85%] rounded-2xl px-4 py-3 sm:max-w-[75%] ${bubbleClass}`}>
				<p className={`mb-1 text-xs font-bold uppercase tracking-[0.2em] ${isPlayer ? "text-black" : isNpc ? npcPalette?.name : "text-amber-300"}`}>
					{isPlayer ? entry.playerName : entry.role === "system" ? "System Action" : isNpc ? speakerName : "Dungeon Master"}
				</p>
				{isPlayer ? <p className="whitespace-pre-wrap">{entry.content}</p> : <ReactMarkdown>{entry.content}</ReactMarkdown>}
			</article>
			{isUser ? (entry.isCurrentPlayer && portraitDataUrl ? <Image src={portraitDataUrl} alt={`${entry.playerName} portrait`} width={34} height={34} unoptimized className="size-[34px] shrink-0 rounded-full border border-amber-200/30 object-cover" /> : <span aria-label={`${entry.playerName} avatar`} className="flex size-[34px] shrink-0 items-center justify-center rounded-full border border-amber-200/30 bg-slate-800 text-xs font-bold text-amber-200">{entry.playerName.slice(0, 1).toLocaleUpperCase()}</span>) : null}
		</div>
	);
});

/** Validates a persisted transcript entry received through the chat API. */
function isSessionMessage(value: unknown): value is SessionMessage {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const message = value as Record<string, unknown>;
	return typeof message.id === "string"
		&& (message.role === "user" || message.role === "ai" || message.role === "system" || message.role === "npc")
		&& typeof message.content === "string"
		&& typeof message.timestamp === "string"
		&& (message.speakerName === undefined || message.speakerName === null || typeof message.speakerName === "string");
}

type SessionCurrency = {
	copper: number;
	silver: number;
	gold: number;
	platinum: number;
};

type SessionInventoryItem = {
	id: string;
	quantity: number;
	isEquipped: boolean;
	slot: string | null;
	item: {
		id: string;
		name: string;
		type: string;
		baseValue: number;
		statModifiers: unknown;
		iconDataUrl: string | null;
	};
};

type SessionCharacter = {
	id: string;
	name: string;
	class: string;
	level: number;
	hp_current: number;
	hp_max: number;
	armor_class: number;
	strength: number;
	dexterity: number;
	constitution: number;
	intelligence: number;
	wisdom: number;
	charisma: number;
	portraitDataUrl: string | null;
	inventoryItems: SessionInventoryItem[];
	currency: SessionCurrency | null;
};

type SessionClientProps = {
	campaign: {
		campaignId: string;
		name: string;
		current_setting: string | null;
		genre: string | null;
		plot: string | null;
		encounterState: string;
		currentTurnIndex: number;
		roundNumber: number;
		participants: Array<{ id: string; characterId: string | null; name: string; kind: string; initiative: number }>;
	};
	character: SessionCharacter;
	messages: SessionMessage[];
	username: string;
	playerCharacterNames: string[];
};

type ClientInventoryState = {
	source: string;
	items: SessionInventoryItem[];
	currency: SessionCurrency;
};

type StreamEvent = {
	event: string;
	data: string;
};

/** Parses one complete SSE record after the fetch reader has assembled its lines. */
function parseStreamEvent(record: string): StreamEvent | null {
	const lines = record.split(/\r?\n/);
	const event = lines.find((line) => line.startsWith("event: "))?.slice(7) ?? "message";
	const data = lines
		.filter((line) => line.startsWith("data: "))
		.map((line) => line.slice(6))
		.join("\n");
	return data ? { event, data } : null;
}

function isParsedCharacterStatus(value: unknown): value is ParsedCharacterStatusFooter {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const status = value as Record<string, unknown>;
	return typeof status.state === "string"
		&& typeof status.str === "number"
		&& typeof status.dex === "number"
		&& typeof status.end === "number"
		&& typeof status.tal === "number"
		&& typeof status.inventory === "string";
}

function isCharacterStats(value: unknown): value is Pick<SessionCharacter, "strength" | "dexterity" | "constitution" | "intelligence" | "wisdom" | "charisma"> {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const stats = value as Record<string, unknown>;
	return ["strength", "dexterity", "constitution", "intelligence", "wisdom", "charisma"]
		.every((field) => typeof stats[field] === "number" && Number.isInteger(stats[field]));
}

const emptyCurrency: SessionCurrency = { copper: 0, silver: 0, gold: 0, platinum: 0 };
const equipmentSlots = [
	["main_hand", "Main hand"],
	["off_hand", "Off hand"],
	["body", "Body armor"],
	["head", "Head"],
	["feet", "Feet"],
	["hands", "Hands"],
	["accessory", "Accessory"],
] as const;

function stripCharacterStatusFooter(content: string): string {
	return stripInventoryLines(stripConditionMetadata(content)
		.replace(/---\s*\*\*Character Status\*\*[^]*?---\s*/gi, "")
		.replace(/(?:^|\n)\s*(?:---\s*)?(?:\*\*)?Character Status(?:\*\*)?\s+State\s*:[\s\S]*?\n\s*Inventory\s*:\s*[^\n]*(?:\n|$)(?:\s*Currency\s*:\s*[^\n]*(?:\n|$))?/i, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim());
}

/**
 * Creates a compact display summary without modifying the authoritative plot.
 * @param plot Full player-authored opening plot.
 * @returns Short campaign-header summary.
 */
function summarizePlotForDisplay(plot: string): string {
	const normalized = plot.replace(/\s+/g, " ").trim();
	if (normalized.length <= 220) {
		return normalized;
	}

	const sentences = normalized.match(/[^.!?]+[.!?]+/g)?.map((sentence) => sentence.trim()) ?? [];
	const sentenceSummary = sentences.slice(0, 2).join(" ");
	if (sentenceSummary.length > 0 && sentenceSummary.length <= 220) {
		return `${sentenceSummary}...`;
	}
	return `${normalized.slice(0, 217).trimEnd()}...`;
}

/**
 * Renders the campaign transcript and coordinates chat and initialization requests.
 * @param props Campaign, current character, initial messages, roster names, and account display name.
 * @returns Responsive gameplay client with an interactive character sheet.
 * @sideEffects Calls session APIs and server actions and updates local transcript state.
 */
export default function SessionClient({
	campaign,
	character,
	messages: initialMessages,
	username,
	playerCharacterNames,
}: SessionClientProps) {
	const [messages, setMessages] = useState(initialMessages);
	const [message, setMessage] = useState("");
	const [isSending, setIsSending] = useState(false);
	const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null);
	const [isInitializing, setIsInitializing] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [recap, setRecap] = useState<string | null>(null);
	const [characterStatus, setCharacterStatus] = useState<ParsedCharacterStatusFooter | null>(null);
	const [statusPulseKey, setStatusPulseKey] = useState(0);
	const [sheetTab, setSheetTab] = useState<"character" | "inventory">("character");
	const [isChatFocusMode, setIsChatFocusMode] = useState(false);
	const [combatState, setCombatState] = useState({ encounterState: campaign.encounterState, currentTurnIndex: campaign.currentTurnIndex, roundNumber: campaign.roundNumber, participants: campaign.participants });
	const [clientInventoryState, setClientInventoryState] = useState<ClientInventoryState | null>(null);
	const [currentCharacter, setCurrentCharacter] = useState(character);
	const initializedCampaign = useRef<string | null>(null);
	const messageInputRef = useRef<HTMLTextAreaElement>(null);
	const logEndRef = useRef<HTMLDivElement>(null);
	const inventoryPropVersion = useMemo(
		() => JSON.stringify({ items: character.inventoryItems, currency: character.currency }),
		[character.inventoryItems, character.currency],
	);
	const freshServerInventory = clientInventoryState?.source === inventoryPropVersion
		? clientInventoryState
		: null;
	const inventoryItems = freshServerInventory?.items ?? character.inventoryItems;
	const currency = freshServerInventory?.currency ?? character.currency ?? emptyCurrency;
	const equippedWeapon = inventoryItems.find(
		(entry) => entry.isEquipped && entry.item.type.toUpperCase() === "WEAPON",
	);
	const weaponModifiers = equippedWeapon
		? readItemStatModifiers(equippedWeapon.item.statModifiers)
		: {};
	const effectiveStrength = calculateEffectiveAbilityScore(currentCharacter.strength, inventoryItems, "strength");
	const effectiveDexterity = calculateEffectiveAbilityScore(currentCharacter.dexterity, inventoryItems, "dexterity");
	const effectiveArmorClass = calculateArmorClass(currentCharacter.armor_class, currentCharacter.dexterity, inventoryItems);
	const knownNpcNames = useMemo(() => [...new Set(messages.flatMap((entry) =>
		entry.role === "npc" && entry.speakerName && isValidNpcSpeakerName(entry.speakerName)
			? [entry.speakerName]
			: [],
	))], [messages]);
	const latestSkillCheck = useMemo(() => messages.reduce<SkillCheckResult | null>((latest, entry) => {
		if (entry.role !== "ai") {
			return latest;
		}
		return parseSkillChecks(stripCharacterStatusFooter(entry.content), entry.id).at(-1) ?? latest;
	}, null), [messages]);
	const transcriptDisplayEntries = useMemo(() => messages.flatMap((messageEntry, messageIndex) => {
		const previousNarration = messages[messageIndex - 1]?.role === "ai" ? messages[messageIndex - 1].content : "";
		const nextNarration = messages[messageIndex + 1]?.role === "ai" ? messages[messageIndex + 1].content : "";
		const displayEntries = messageEntry.id === streamingMessageId
			? parseTranscriptSegments(messageEntry.content, true, playerCharacterNames, knownNpcNames).map((segment, index) => ({
				...messageEntry,
				id: `${messageEntry.id}-segment-${index}`,
				role: segment.role,
				content: segment.content,
				speakerName: segment.speakerName,
			}))
			: messageEntry.role === "ai"
				? parseTranscriptSegments(messageEntry.content, false, playerCharacterNames, knownNpcNames).map((segment, index) => ({
					...messageEntry,
					id: `${messageEntry.id}-segment-${index}`,
					role: segment.role,
					content: segment.content,
					speakerName: segment.speakerName,
				}))
				: [messageEntry];
		return displayEntries.map((entry) => {
			const isNpc = entry.role === "npc";
			const storedSpeakerName = entry.speakerName?.trim() ?? "";
			const isPlaceholderSpeaker = /^(?:you|player|player character)$/i.test(storedSpeakerName);
			const isUnresolvedSpeaker = isNpc && (isPlaceholderSpeaker || !knownNpcNames.some((name) => name.toLocaleLowerCase() === storedSpeakerName.toLocaleLowerCase()));
			const contextBefore = isUnresolvedSpeaker
				? messages.slice(Math.max(0, messageIndex - 12), messageIndex).map((message) => message.content).join("\n")
				: previousNarration;
			const contextAfter = isUnresolvedSpeaker
				? messages.slice(messageIndex + 1, messageIndex + 4).map((message) => message.content).join("\n")
				: nextNarration;
			const contextualSpeaker = isUnresolvedSpeaker
				? inferAttributedNpcSpeaker(contextBefore, contextAfter, playerCharacterNames, knownNpcNames)
				: null;
			const speakerName = contextualSpeaker ?? (isPlaceholderSpeaker ? "Unknown NPC" : storedSpeakerName || "Unknown NPC");
			const playerName = entry.speakerName?.trim() || currentCharacter.name;
			return {
				...entry,
				content: stripCharacterStatusFooter(entry.content),
				speakerName: isNpc ? speakerName : entry.speakerName,
				playerName,
				isCurrentPlayer: playerName === currentCharacter.name,
			};
		});
	}), [messages, streamingMessageId, playerCharacterNames, knownNpcNames, currentCharacter.name]);
	const shouldShowOpeningPlaceholder = isInitializing && !messages.some((entry) => entry.role === "ai" || entry.role === "npc");

	useEffect(() => {
		logEndRef.current?.scrollIntoView({ behavior: "smooth" });
	}, [messages]);

	useEffect(() => {
		const input = messageInputRef.current;
		if (!input) {
			return;
		}
		input.style.height = "auto";
		const maxHeight = 192;
		input.style.height = `${Math.min(input.scrollHeight, maxHeight)}px`;
		input.style.overflowY = input.scrollHeight > maxHeight ? "auto" : "hidden";
	}, [message]);

	useEffect(() => {
		if (initializedCampaign.current === campaign.campaignId) {
			return;
		}
		initializedCampaign.current = campaign.campaignId;

		/** Loads a first opening or returning-player recap once per campaign. */
		async function initializeSession() {
			try {
				const response = await fetch("/api/session/initialize", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ campaignId: campaign.campaignId }),
				});
				const data = (await response.json()) as {
					mode?: "opening" | "recap";
					text?: unknown;
					messages?: unknown;
					summary?: unknown;
					inventoryItems?: unknown;
					currency?: unknown;
					characterStatus?: unknown;
					characterStats?: unknown;
					error?: unknown;
				};

				if (!response.ok) {
					throw new Error(typeof data.error === "string" ? data.error : "The session could not be initialized.");
				}

				if (data.mode === "opening" && (typeof data.text === "string" || Array.isArray(data.messages))) {
					updateInventory(data.inventoryItems, data.currency, data.characterStatus, data.characterStats);
					const openingMessages = Array.isArray(data.messages) ? data.messages.filter(isSessionMessage) : [];
					setMessages((current) => openingMessages.length > 0
						? [...current, ...openingMessages]
						: typeof data.text === "string"
							? [...current, { id: `opening-${Date.now()}`, role: "ai", content: data.text, timestamp: new Date().toISOString() }]
							: current);
				} else if (data.mode === "recap" && typeof data.summary === "string") {
					setRecap(data.summary);
					updateInventory(undefined, undefined, data.characterStatus, data.characterStats);
				}
				if (isParsedCharacterStatus(data.characterStatus)) {
					setCharacterStatus(data.characterStatus);
				}
			} catch (initializationError) {
				setError(initializationError instanceof Error ? initializationError.message : "The session could not be initialized.");
			} finally {
				setIsInitializing(false);
			}
		}

		void initializeSession();
	}, [campaign.campaignId]);

	/**
	 * Sends free-form player text to the selected campaign's chat endpoint.
	 * @param event Form submission event.
	 * @returns Promise resolved after AI response or error handling.
	 * @sideEffects Optimistically updates the transcript and posts to /api/chat.
	 */
	async function handleSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const text = message.trim();
		if (!text || isSending) {
			return;
		}

		const optimisticMessage: SessionMessage = {
			id: `pending-user-${Date.now()}`,
			role: "user",
			content: text,
			timestamp: new Date().toISOString(),
			speakerName: currentCharacter.name,
		};
		setMessage("");
		setError(null);
		setStreamingMessageId(null);
		setMessages((current) => [...current, optimisticMessage]);
		setIsSending(true);
		let streamedMessageIdForRequest: string | null = null;

		try {
			const response = await fetch("/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ campaignId: campaign.campaignId, message: text }),
			});
			if (!response.ok) {
				const data = (await response.json()) as { error?: unknown };
				throw new Error(typeof data.error === "string" ? data.error : "The Dungeon Master could not answer.");
			}
			if (!response.body) {
				throw new Error("The Dungeon Master returned no stream.");
			}

			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			let eventBuffer = "";
			let streamedText = "";
			let streamedId: string | null = null;
			let receivedMetadata = false;

			const applyEvent = (record: string) => {
				const parsed = parseStreamEvent(record);
				if (!parsed) {
					return;
				}

				if (parsed.event === "error") {
					const errorData = JSON.parse(parsed.data) as { error?: unknown };
					throw new Error(typeof errorData.error === "string" ? errorData.error : "The Dungeon Master could not answer.");
				}

				if (parsed.event === "chunk") {
					const chunkData = JSON.parse(parsed.data) as { text?: unknown };
					if (typeof chunkData.text !== "string") {
						return;
					}
					streamedText += chunkData.text;
					if (!streamedId) {
						streamedId = `streaming-ai-${Date.now()}`;
						streamedMessageIdForRequest = streamedId;
						setStreamingMessageId(streamedId);
						setMessages((current) => [...current, { id: streamedId as string, role: "ai", content: streamedText, timestamp: new Date().toISOString() }]);
					} else {
						setMessages((current) => current.map((entry) => entry.id === streamedId ? { ...entry, content: streamedText } : entry));
					}
					return;
				}

				if (parsed.event === "metadata") {
					const metadata = JSON.parse(parsed.data) as {
						marker?: unknown;
						messages?: unknown;
						inventoryItems?: unknown;
						currency?: unknown;
						characterStatus?: unknown;
					};
					if (metadata.marker !== "[METADATA]" || !Array.isArray(metadata.messages)) {
						throw new Error("The Dungeon Master returned incomplete stream metadata.");
					}
					const transcriptMessages = metadata.messages.filter(isSessionMessage);
					if (transcriptMessages.length !== metadata.messages.length) {
						throw new Error("The Dungeon Master returned invalid transcript entries.");
					}
					receivedMetadata = true;
					setMessages((current) => {
						const streamedIndex = streamedId ? current.findIndex((entry) => entry.id === streamedId) : -1;
						if (streamedIndex < 0) {
							return [...current, ...transcriptMessages];
						}
						return [
							...current.slice(0, streamedIndex),
							...transcriptMessages,
							...current.slice(streamedIndex + 1),
						];
					});
					updateInventory(metadata.inventoryItems, metadata.currency, metadata.characterStatus);
				}
			};

			while (true) {
				const { done, value } = await reader.read();
				eventBuffer += decoder.decode(value, { stream: !done });
				const records = eventBuffer.split("\n\n");
				eventBuffer = records.pop() ?? "";
				for (const record of records) {
					applyEvent(record);
				}
				if (done) {
					break;
				}
			}
			if (eventBuffer.trim()) {
				applyEvent(eventBuffer);
			}
			if (!receivedMetadata) {
				throw new Error("The Dungeon Master stream ended before persistence completed.");
			}
		} catch (requestError) {
			setMessages((current) => current.filter((entry) => entry.id !== optimisticMessage.id && entry.id !== streamedMessageIdForRequest));
			setError(requestError instanceof Error ? requestError.message : "The Dungeon Master could not answer.");
		} finally {
			setIsSending(false);
			setStreamingMessageId(null);
		}
	}

	/** Keeps Shift+Enter in the composer and submits on a plain Enter. */
	function handleMessageKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
		if (event.key !== "Enter" || event.shiftKey) {
			return;
		}
		event.preventDefault();
		event.currentTarget.form?.requestSubmit();
	}

	/** Appends local roll and AI-resolution messages to the transcript. */
	function handleActionMessages(actionMessages: ActionMessage[]) {
		const timestamp = Date.now();
		setMessages((current) => [
			...current,
			...actionMessages.map((entry, index) => ({
				id: `action-${timestamp}-${index}`,
				role: entry.role,
				content: entry.content,
				timestamp: new Date(timestamp + index).toISOString(),
			})),
		]);
	}

	/** Applies inventory/currency values returned from a server chat response. */
	function updateInventory(items: unknown, balance: unknown, status: unknown, stats?: unknown) {
		const nextItems = Array.isArray(items) ? (items as SessionInventoryItem[]) : inventoryItems;
		const nextCurrency = typeof balance === "object" && balance !== null && "gold" in balance
			? (balance as SessionCurrency)
			: currency;
		setClientInventoryState({ source: inventoryPropVersion, items: nextItems, currency: nextCurrency });
		if (isCharacterStats(stats)) {
			setCurrentCharacter((current) => ({ ...current, ...stats }));
		}
		if (isParsedCharacterStatus(status)) {
			setCharacterStatus(status);
			setStatusPulseKey((current) => current + 1);
		}
	}

	return (
		<main className="min-h-dvh bg-slate-950 text-slate-100">
			<div className="mx-auto grid min-h-dvh max-w-7xl lg:grid-cols-[minmax(0,1fr)_320px]">
				<section className="flex h-dvh min-h-0 min-w-0 flex-col border-slate-800 lg:h-screen lg:max-h-screen lg:border-r">
					<header className="border-b border-slate-800 bg-slate-900/80 px-5 py-5 sm:px-8">
						<div className={isChatFocusMode ? "hidden sm:block" : ""}>
							<AccountControls username={username} />
						</div>
						<div className="flex items-center justify-between gap-3">
							<div className={isChatFocusMode ? "hidden sm:block" : ""}>
								<p className="mt-5 text-xs font-semibold uppercase tracking-[0.3em] text-amber-300">Active campaign</p>
								<h1 className="mt-2 text-2xl font-semibold text-white">{campaign.name}</h1>
							</div>
							<button type="button" aria-pressed={isChatFocusMode} onClick={() => setIsChatFocusMode((current) => !current)} className="ml-auto min-h-11 rounded-lg border border-amber-300/60 px-4 text-xs font-bold uppercase tracking-widest text-amber-200 sm:hidden">
								{isChatFocusMode ? "Exit focus" : "Focus chat"}
							</button>
						</div>
						<div className={isChatFocusMode ? "hidden sm:block" : ""}>
							{campaign.current_setting ? <p className="mt-2 max-w-3xl text-sm text-slate-400">{campaign.current_setting}</p> : null}
							<div className="mt-3 flex flex-wrap gap-2 text-xs text-slate-500">
								{campaign.genre ? <span>{campaign.genre}</span> : null}
								{campaign.plot ? <span title="Full opening plot is preserved for the Dungeon Master">{summarizePlotForDisplay(campaign.plot)}</span> : null}
							</div>
						</div>
					</header>

					<div className="session-transcript min-h-0 flex-1 overflow-y-auto overscroll-y-auto touch-pan-y px-4 py-6 sm:px-8">
						<div className="mx-auto flex max-w-3xl flex-col gap-4">
							{recap ? (
								<aside className="rounded-xl border border-amber-300/20 bg-amber-300/5 px-4 py-3 text-sm leading-6 text-amber-100">
									<p className="mb-1 text-xs font-bold uppercase tracking-[0.2em] text-amber-300">Campaign recap</p>
									<p className="whitespace-pre-wrap">{recap}</p>
								</aside>
							) : null}

							{shouldShowOpeningPlaceholder ? (
								<div className="flex justify-start">
									<div className="rounded-2xl rounded-bl-sm border border-slate-700 bg-slate-900 px-4 py-3 text-sm text-slate-300">
										<p className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">Dungeon Master</p>
										<p className="mt-1">is writing your story...</p>
									</div>
								</div>
							) : null}

							{messages.length === 0 && !isInitializing ? (
								<div className="rounded-xl border border-dashed border-slate-700 px-6 py-12 text-center text-sm text-slate-400">
									The road is quiet. Tell the Dungeon Master what your party does.
								</div>
							) : null}

							{transcriptDisplayEntries.map((entry) => (
								<TranscriptBubble key={entry.id} entry={entry} portraitDataUrl={currentCharacter.portraitDataUrl} />
							))}
							{streamingMessageId && !transcriptDisplayEntries.some((entry) => entry.id.startsWith(`${streamingMessageId}-segment-`)) ? (
								<div key={`${streamingMessageId}-placeholder`} className="self-start rounded-2xl border border-slate-700 bg-slate-900 px-4 py-3 text-sm text-slate-400">The Dungeon Master is speaking...</div>
							) : null}

							{isSending && !streamingMessageId ? <div className="flex justify-start"><div className="rounded-2xl rounded-bl-sm border border-slate-700 bg-slate-900 px-4 py-3 text-sm text-slate-400">The Dungeon Master is thinking...</div></div> : null}
							<div ref={logEndRef} />
						</div>
					</div>

					<div className={isChatFocusMode ? "hidden sm:block" : ""}>
					<ActionBar
						campaignId={campaign.campaignId}
						characterName={character.name}
						strengthScore={effectiveStrength}
						dexterityScore={effectiveDexterity}
						level={character.level}
						weapon={equippedWeapon ? { name: equippedWeapon.item.name, modifiers: weaponModifiers } : null}
						characterId={character.id}
						encounterState={combatState.encounterState}
						currentTurnIndex={combatState.currentTurnIndex}
						participants={combatState.participants}
						onCombatState={setCombatState}
						disabled={isSending}
						onMessages={handleActionMessages}
						onInventoryUpdate={updateInventory}
						onError={setError}
						onBusyChange={setIsSending}
					/>
					</div>

					<div className="border-t border-slate-800 bg-slate-900/80 p-4 sm:p-6">
						<form onSubmit={handleSubmit} className="mx-auto flex max-w-3xl gap-3">
							<label htmlFor="message" className="sr-only">What does your party do?</label>
							<textarea
								id="message"
								ref={messageInputRef}
								value={message}
								onChange={(event) => setMessage(event.target.value)}
								onKeyDown={handleMessageKeyDown}
								disabled={isSending}
								rows={1}
								placeholder="What does your party do?"
								className="min-h-12 max-h-48 min-w-0 flex-1 resize-none overflow-y-hidden rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-sm leading-6 text-white outline-none placeholder:text-slate-600 focus:border-amber-300 disabled:opacity-60"
							/>
							<button type="submit" disabled={isSending || !message.trim()} className="rounded-lg bg-amber-300 px-5 py-3 text-xs font-bold uppercase tracking-widest text-slate-950 hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-50">Send</button>
						</form>
						{error ? <p className="mx-auto mt-3 max-w-3xl text-sm text-red-300" role="alert">{error}</p> : null}
					</div>
				</section>

				<aside className={`border-t border-slate-800 bg-slate-900/40 p-6 lg:sticky lg:top-0 lg:h-screen lg:overflow-y-auto lg:border-t-0 ${isChatFocusMode ? "hidden sm:block" : ""}`}>
					<div className="flex border-b border-slate-800" role="tablist" aria-label="Character details">
						<button type="button" role="tab" aria-selected={sheetTab === "character"} onClick={() => setSheetTab("character")} className={`border-b-2 px-3 py-3 text-xs font-bold uppercase tracking-widest ${sheetTab === "character" ? "border-amber-300 text-amber-200" : "border-transparent text-slate-500"}`}>Character</button>
						<button type="button" role="tab" aria-selected={sheetTab === "inventory"} onClick={() => setSheetTab("inventory")} className={`border-b-2 px-3 py-3 text-xs font-bold uppercase tracking-widest ${sheetTab === "inventory" ? "border-amber-300 text-amber-200" : "border-transparent text-slate-500"}`}>Inventory</button>
					</div>

					{sheetTab === "character" ? (
						<div>
						<div className="mt-5 rounded-xl border border-slate-800 bg-slate-950/70 p-5">
							{currentCharacter.portraitDataUrl ? <div className="relative mb-5 aspect-[4/3] overflow-hidden rounded-lg border border-slate-800"><Image src={currentCharacter.portraitDataUrl} alt={`${currentCharacter.name} portrait`} fill unoptimized sizes="320px" className="object-cover object-[center_35%]" /></div> : null}
							<h2 className="text-xl font-semibold text-white">{character.name}</h2>
							<p className="mt-1 text-sm text-slate-400">Level {character.level} {character.class}</p>
							<div className="mt-5 grid grid-cols-2 gap-3 text-sm">
								<div className="rounded-lg bg-slate-900 p-3"><p className="text-xs uppercase text-slate-500">HP</p><p className="mt-1 font-semibold text-white">{character.hp_current}/{character.hp_max}</p></div>
								<div className="rounded-lg bg-slate-900 p-3"><p className="text-xs uppercase text-slate-500">AC</p><p className="mt-1 font-semibold text-white">{effectiveArmorClass}</p></div>
							</div>
							<p className="mt-4 text-sm text-slate-400">{character.hp_current <= character.hp_max / 2 ? "Injured" : "Healthy"}</p>
							{characterStatus ? (
								<section key={statusPulseKey} className="status-update mt-5 border-t border-slate-800 pt-4">
									<h3 className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">Latest DM status</h3>
									<p className="mt-2 text-sm text-slate-300">{characterStatus.state}</p>
									<dl className="mt-3 grid grid-cols-2 gap-y-2 text-sm">
										{([["STR", characterStatus.str], ["DEX", characterStatus.dex], ["END", characterStatus.end], ["TAL", characterStatus.tal]] as const).map(([label, value]) => <div key={label} className="flex justify-between pr-3"><dt className="text-slate-500">{label}</dt><dd className="font-semibold text-slate-200">{value}/100</dd></div>)}
									</dl>
								</section>
							) : null}
							<dl className="mt-5 grid grid-cols-2 gap-y-3 text-sm">
								{([
									["STR", effectiveStrength],
									["DEX", effectiveDexterity],
									["CON", calculateEffectiveAbilityScore(currentCharacter.constitution, inventoryItems, "constitution")],
									["INT", calculateEffectiveAbilityScore(currentCharacter.intelligence, inventoryItems, "intelligence")],
									["WIS", calculateEffectiveAbilityScore(currentCharacter.wisdom, inventoryItems, "wisdom")],
									["CHA", calculateEffectiveAbilityScore(currentCharacter.charisma, inventoryItems, "charisma")],
								] as const).map(([label, value]) => <div key={label} className="flex justify-between pr-3"><dt className="text-slate-500">{label}</dt><dd className="font-semibold text-slate-200">{value} / 20</dd></div>)}
							</dl>
						</div>
						{latestSkillCheck ? <SkillCheckDice key={latestSkillCheck.id} check={latestSkillCheck} /> : null}
						</div>
					) : (
						<div className="mt-5 space-y-6">
							<section className="border-b border-slate-800 pb-5">
								<p className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">Purse</p>
								<p className="mt-2 text-3xl font-semibold text-white">{currency.gold} gp</p>
								<p className="mt-2 text-sm text-slate-400">{currency.platinum} pp · {currency.silver} sp · {currency.copper} cp</p>
							</section>
							<section>
								<h2 className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">Equipment slots</h2>
								<dl className="mt-3 space-y-2">{equipmentSlots.map(([slot, label]) => {
									const equipped = inventoryItems.find((entry) => entry.isEquipped && entry.slot === slot);
									return <div key={slot} className="flex justify-between gap-3 border-b border-slate-800 py-2 text-sm"><dt className="text-slate-500">{label}</dt><dd className="text-right text-slate-200">{equipped ? `${equipped.item.name} x${equipped.quantity}` : "Empty"}</dd></div>;
								})}</dl>
							</section>
							<section>
								<h2 className="text-xs font-bold uppercase tracking-[0.2em] text-amber-300">Pack</h2>
								{inventoryItems.length ? <ul className="mt-3 space-y-3">{inventoryItems.map((entry) => {
									const modifiers = readItemStatModifiers(entry.item.statModifiers);
									return <li key={entry.id} className="flex items-center justify-between gap-3 border-b border-slate-800 pb-3"><div className="flex min-w-0 items-center gap-3"><GeneratedItemIcon itemId={entry.item.id} itemName={entry.item.name} initialImage={entry.item.iconDataUrl} /><div className="min-w-0"><p className="truncate text-sm font-medium text-white">{entry.item.name} x{entry.quantity}</p><p className="mt-1 text-xs uppercase text-slate-500">{entry.item.type.toLowerCase()}{entry.slot ? ` · ${entry.slot.replaceAll("_", " ")}` : ""}</p>{modifiers.condition || modifiers.durability !== undefined ? <p className="mt-1 text-xs text-slate-400">{modifiers.condition ? `Condition: ${modifiers.condition}` : null}{modifiers.condition && modifiers.durability !== undefined ? " · " : null}{modifiers.durability !== undefined ? `Durability: ${modifiers.durability}/100` : null}</p> : null}</div></div>{entry.item.type === "WEAPON" || entry.item.type === "ARMOR" ? <form action={toggleInventoryEquipment.bind(null, entry.id)}><button type="submit" className="shrink-0 text-xs font-bold uppercase tracking-wider text-amber-200 hover:text-white">{entry.isEquipped ? "Unequip" : "Equip"}</button></form> : null}</li>;
								})}</ul> : <p className="mt-3 text-sm text-slate-500">Your pack is empty.</p>}
							</section>
						</div>
					)}
				</aside>
			</div>
		</main>
	);
}
