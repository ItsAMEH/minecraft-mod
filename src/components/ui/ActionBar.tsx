/** Client-side deterministic weapon attack control for the gameplay session. */
"use client";

import { useState } from "react";
import {
	calculateProficiencyBonus,
	calculateWeaponAttack,
	rollD20,
	type ItemStatModifiers,
} from "@/lib/engine/rules";

export type ActionMessage = {
	role: "system" | "ai";
	content: string;
};

type ActionBarProps = {
	campaignId: string;
	characterId: string;
	characterName: string;
	strengthScore: number;
	dexterityScore: number;
	level: number;
	weapon: { name: string; modifiers: ItemStatModifiers } | null;
	encounterState: string;
	currentTurnIndex: number;
	participants: Array<{ id: string; characterId: string | null; name: string; kind: string; initiative: number }>;
	onCombatState: (state: { encounterState: string; currentTurnIndex: number; roundNumber: number; participants: ActionBarProps["participants"] }) => void;
	disabled?: boolean;
	onMessages: (messages: ActionMessage[]) => void;
	onInventoryUpdate: (inventoryItems: unknown, currency: unknown, characterStatus: unknown) => void;
	onError: (message: string | null) => void;
	onBusyChange: (isBusy: boolean) => void;
};

type ChatResponse = {
	text?: unknown;
	error?: unknown;
	inventoryItems?: unknown;
	currency?: unknown;
	characterStatus?: unknown;
};

/** Parses one complete server-sent event record from the combat stream. */
function parseStreamRecord(record: string): { event: string; data: string } | null {
	const lines = record.split(/\r?\n/);
	const event = lines.find((line) => line.startsWith("event: "))?.slice(7) ?? "message";
	const data = lines.filter((line) => line.startsWith("data: ")).map((line) => line.slice(6)).join("\n");
	return data ? { event, data } : null;
}

/**
 * Rolls locally, sends the authoritative result to Gemini, and reports the response.
 * @param props Campaign, acting character, weapon, and parent state callbacks.
 * @returns The themed Roll Attack control.
 * @sideEffects Generates a local die roll and calls /api/chat.
 */
export default function ActionBar({
	campaignId,
	characterName,
	strengthScore,
	dexterityScore,
	level,
	weapon,
	characterId,
	encounterState,
	currentTurnIndex,
	participants,
	onCombatState,
	disabled = false,
	onMessages,
	onInventoryUpdate,
	onError,
	onBusyChange,
}: ActionBarProps) {
	const [isRolling, setIsRolling] = useState(false);
	const activeParticipant = participants[currentTurnIndex];
	const isCurrentTurn = encounterState !== "IN_COMBAT" || activeParticipant?.characterId === characterId;

	/** Starts an encounter or advances the active participant's turn server-side. */
	async function handleCombatAction(action: "start" | "end-turn") {
		try {
			const response = await fetch("/api/combat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ campaignId, action }),
			});
			const data = await response.json() as { error?: unknown; encounterState?: string; currentTurnIndex?: number; roundNumber?: number; participants?: ActionBarProps["participants"] };
			if (!response.ok || !data.participants || typeof data.currentTurnIndex !== "number" || typeof data.roundNumber !== "number" || typeof data.encounterState !== "string") {
				throw new Error(typeof data.error === "string" ? data.error : "The encounter state could not be updated.");
			}
			onCombatState({ encounterState: data.encounterState, currentTurnIndex: data.currentTurnIndex, roundNumber: data.roundNumber, participants: data.participants });
		} catch (error) {
			onError(error instanceof Error ? error.message : "The encounter state could not be updated.");
		}
	}

	/** Rolls an attack and asks the Dungeon Master to narrate the outcome. */
	async function handleRoll() {
		if (disabled || isRolling) {
			return;
		}

		setIsRolling(true);
		onBusyChange(true);
		onError(null);

		const baseRoll = rollD20().total;
		const ability = weapon?.modifiers.weaponAbility ?? "strength";
		const abilityScore = ability === "dexterity" ? dexterityScore : strengthScore;
		const attack = calculateWeaponAttack(baseRoll, abilityScore, level, weapon?.modifiers);
		const weaponName = weapon?.name ?? "unarmed strike";
		const actionText = `System Action: ${characterName} attacks with ${weaponName} and rolls ${attack.total} (d20: ${baseRoll}, ${ability.toUpperCase()} modifier: ${attack.abilityModifier}, proficiency: ${attack.proficiencyBonus}${attack.itemBonus ? `, item bonus: ${attack.itemBonus}` : ""}). Resolve this attack.`;

		try {
			const response = await fetch("/api/chat", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ campaignId, message: actionText, role: "system" }),
			});
			if (!response.ok) {
				const data = (await response.json()) as ChatResponse;
				throw new Error(typeof data.error === "string" ? data.error : "The Dungeon Master could not resolve the attack.");
			}
			if (!response.body) {
				throw new Error("The Dungeon Master returned no combat stream.");
			}

			const reader = response.body.getReader();
			const decoder = new TextDecoder();
			let buffer = "";
			let metadata: ChatResponse | null = null;
			while (true) {
				const { done, value } = await reader.read();
				buffer += decoder.decode(value, { stream: !done });
				const records = buffer.split("\n\n");
				buffer = records.pop() ?? "";
				for (const record of records) {
					const parsed = parseStreamRecord(record);
					if (!parsed) continue;
					const data = JSON.parse(parsed.data) as ChatResponse & { text?: unknown; error?: unknown };
					if (parsed.event === "error") {
						throw new Error(typeof data.error === "string" ? data.error : "The Dungeon Master could not resolve the attack.");
					}
					if (parsed.event === "chunk" && typeof data.text === "string") {
					}
					if (parsed.event === "metadata") {
						metadata = data;
					}
				}
				if (done) break;
			}
			if (buffer.trim()) {
				const parsed = parseStreamRecord(buffer);
				if (parsed?.event === "metadata") metadata = JSON.parse(parsed.data) as ChatResponse;
			}
			if (!metadata || typeof metadata.text !== "string") {
				throw new Error("The Dungeon Master stream ended before the attack was persisted.");
			}

			onInventoryUpdate(metadata.inventoryItems, metadata.currency, metadata.characterStatus);
			onMessages([
				{ role: "system", content: actionText },
				{ role: "ai", content: metadata.text },
			]);
		} catch (error) {
			onError(error instanceof Error ? error.message : "The Dungeon Master could not resolve the attack.");
		} finally {
			setIsRolling(false);
			onBusyChange(false);
		}
	}

	return (
		<div className="border-t border-slate-800 bg-slate-950/60 px-4 py-3 sm:px-6">
			<div className="mx-auto flex max-w-3xl items-center justify-between gap-4">
				<div>
					<p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-300">Actions</p>
					<p className="mt-1 text-xs text-slate-500">
						{weapon ? `Attack with ${weapon.name}.` : "Make an unarmed attack."} Proficiency +{calculateProficiencyBonus(level)}.
					</p>
				</div>
				<div className="flex items-center gap-2">
				{encounterState === "OUT_OF_COMBAT" ? <button type="button" onClick={() => void handleCombatAction("start")} disabled={disabled} className="rounded-lg border border-emerald-300/70 bg-emerald-300/10 px-3 py-2.5 text-xs font-bold uppercase tracking-widest text-emerald-200 hover:bg-emerald-300 hover:text-slate-950">Start Encounter</button> : null}
				{encounterState === "IN_COMBAT" ? <>
					<button type="button" onClick={() => void handleRoll()} disabled={disabled || isRolling || !isCurrentTurn} className="rounded-lg border border-amber-300/70 bg-amber-300/10 px-3 py-2.5 text-xs font-bold uppercase tracking-widest text-amber-200 hover:bg-amber-300 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-50">Main Action</button>
					<button type="button" onClick={() => onError("Describe your bonus action in the chat input.")} disabled={disabled || !isCurrentTurn} className="rounded-lg border border-slate-600 px-3 py-2.5 text-xs font-bold uppercase tracking-widest text-slate-300 hover:border-slate-400 disabled:cursor-not-allowed disabled:opacity-50">Bonus Action</button>
					<button type="button" onClick={() => void handleCombatAction("end-turn")} disabled={disabled || !isCurrentTurn} className="rounded-lg border border-slate-600 px-3 py-2.5 text-xs font-bold uppercase tracking-widest text-slate-300 hover:border-slate-400 disabled:cursor-not-allowed disabled:opacity-50">End Turn</button>
				</> : null}
				<button
					type="button"
					onClick={handleRoll}
					disabled={disabled || isRolling}
					className="rounded-lg border border-amber-300/70 bg-amber-300/10 px-4 py-2.5 text-xs font-bold uppercase tracking-widest text-amber-200 transition hover:bg-amber-300 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-50"
				>
					{isRolling ? "Resolving..." : "Roll Attack"}
				</button>
				</div>
			</div>
		</div>
	);
}
