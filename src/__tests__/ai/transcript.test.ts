// src/__tests__/ai/transcript.test.ts
import { describe, expect, it } from "vitest";
import {
	normalizeStoredTranscriptMessages,
	parseTranscriptSegments,
	selectRecentPlayerConversation,
	selectRecentTranscriptContext,
} from "@/lib/ai/transcript";

describe("parseTranscriptSegments", () => {
	it("separates tagged NPC speech from narrator prose", () => {
		const segments = parseTranscriptSegments(
			"The cabin door swings open.\n\n[[NPC_DIALOGUE: Captain Vela]]Hold your fire![[/NPC_DIALOGUE]]\n\nThe crew lowers their weapons.",
		);

		expect(segments).toEqual([
			{ role: "ai", content: "The cabin door swings open." },
			{ role: "npc", speakerName: "Captain Vela", content: "Hold your fire!" },
			{ role: "ai", content: "The crew lowers their weapons." },
		]);
	});

	it("recovers a later NPC marker when an earlier NPC dialogue marker is unclosed", () => {
		const segments = parseTranscriptSegments(
			"[[NPC_DIALOGUE: Hesketh]]From the western frontier, ma'am. He brought a sealed box.\n\nThe room grows quiet.\n\nLirael looks at you. [[NPC_DIALOGUE: Lirael Vaelenn]]Do we see the messenger?[[/NPC_DIALOGUE]]",
		);

		expect(segments).toEqual([
			{ role: "npc", speakerName: "Hesketh", content: "From the western frontier, ma'am. He brought a sealed box." },
			{ role: "ai", content: "The room grows quiet.\n\nLirael looks at you." },
			{ role: "npc", speakerName: "Lirael Vaelenn", content: "Do we see the messenger?" },
		]);
	});

	it("splits clearly attributed named dialogue without requiring a marker", () => {
		const segments = parseTranscriptSegments('Captain Vela says, "Hold your fire!" The crew lowers their weapons.');

		expect(segments).toEqual([
			{ role: "ai", content: "Captain Vela says," },
			{ role: "npc", speakerName: "Captain Vela", content: "Hold your fire!" },
			{ role: "ai", content: "The crew lowers their weapons." },
		]);
	});

	it("uses the established NPC when a first-person contraction is emitted as the speaker label", () => {
		const segments = parseTranscriptSegments(
			"She walks back to the bed. [[NPC_DIALOGUE: I'll]]I'm glad you slept well, Rin.[[/NPC_DIALOGUE]]",
			false,
			["Rin"],
			["Lirael"],
			"Lirael",
		);

		expect(segments).toEqual([
			{ role: "ai", content: "She walks back to the bed." },
			{ role: "npc", speakerName: "Lirael", content: "I'm glad you slept well, Rin." },
		]);
	});

	it("folds an echoed player line into the narrator bubble instead of a YOU bubble", () => {
		const segments = parseTranscriptSegments(
			"You say, [[NPC_DIALOGUE: You]]I slept great![[/NPC_DIALOGUE]]",
			false,
			["Rin"],
			["Lirael"],
			"Lirael",
		);

		expect(segments).toEqual([{ role: "ai", content: "You say, I slept great!" }]);
	});

	it("keeps readable YOU markers and ordinary You-say quotes in narrator prose", () => {
		const readableMarkerSegments = parseTranscriptSegments(
			"You say, [NPC Dialogue: You]I slept great!",
			false,
			["Rin"],
			["Lirael"],
			"Lirael",
		);
		const quotedSegments = parseTranscriptSegments('You say, "I slept great!"', false, ["Rin"], ["Lirael"], "Lirael");

		expect(readableMarkerSegments).toEqual([{ role: "ai", content: "You say, I slept great!" }]);
		expect(quotedSegments).toEqual([{ role: "ai", content: 'You say, "I slept great!"' }]);
	});

	it("parses literal NPC Name: dialogue labels", () => {
		const segments = parseTranscriptSegments("She turns toward the doorway.\nNPC Lirael: The carriage is waiting.");

		expect(segments).toEqual([
			{ role: "ai", content: "She turns toward the doorway." },
			{ role: "npc", speakerName: "Lirael", content: "The carriage is waiting." },
		]);
	});

	it("repairs already-persisted I'll and You bubbles for the active transcript", () => {
		const messages = normalizeStoredTranscriptMessages([
			{ id: "npc-good", role: "npc", speakerName: "Lirael", content: "Good morning.", timestamp: "1" },
			{ id: "npc-bad", role: "npc", speakerName: "I'll", content: "I'm glad you slept well, Rin.", timestamp: "2" },
			{ id: "dm-echo", role: "ai", content: "You say", timestamp: "3" },
			{ id: "player-echo", role: "npc", speakerName: "You", content: "I slept great!", timestamp: "4" },
		], ["Rin"]);

		expect(messages).toEqual([
			{ id: "npc-good", role: "npc", speakerName: "Lirael", content: "Good morning.", timestamp: "1" },
			{ id: "npc-bad", role: "npc", speakerName: "Lirael", content: "I'm glad you slept well, Rin.", timestamp: "2" },
			{ id: "dm-echo", role: "ai", content: "You say, I slept great!", timestamp: "3" },
		]);
	});
});

describe("selectRecentPlayerConversation", () => {
	const message = (id: string, role: string, senderUserId: string | null, content: string) => ({
		id,
		role,
		senderUserId,
		content,
		timestamp: id,
	});

	it("selects the viewer's latest action and all AI/NPC replies before the next player action", () => {
		const messages = [
			message("1", "user", "PLAYER_A", "Older A action"),
			message("2", "ai", null, "Older response"),
			message("3", "user", "PLAYER_B", "Other player's action"),
			message("4", "user", "PLAYER_A", "Latest A action"),
			message("5", "ai", null, "Narrator reply"),
			message("6", "npc", null, "NPC reply"),
			message("7", "system", "PLAYER_B", "Other player's next turn"),
			message("8", "ai", null, "Other player's response"),
		];

		expect(selectRecentPlayerConversation(messages, "PLAYER_A")).toEqual(messages.slice(3, 6));
	});

	it("uses the latest unowned legacy action when the player has no tagged messages", () => {
		const messages = [
			message("1", "user", null, "Legacy action"),
			message("2", "ai", null, "Legacy response"),
			message("3", "user", "PLAYER_B", "Another player's new action"),
			message("4", "ai", null, "Another player's response"),
		];

		expect(selectRecentPlayerConversation(messages, "PLAYER_A")).toEqual(messages.slice(0, 2));
	});

	it("shows a campaign's latest opening response when no player action exists", () => {
		const messages = [
			message("1", "ai", null, "Opening narration"),
			message("2", "npc", null, "Opening NPC line"),
		];

		expect(selectRecentPlayerConversation(messages, "PLAYER_A")).toEqual(messages);
	});
});

describe("selectRecentTranscriptContext", () => {
	const message = (id: string, role: "user" | "ai" | "npc" | "system") => ({
		id,
		role,
		content: id,
		timestamp: id,
	});

	it("extends the row window to include the action that prompted a split response", () => {
		const messages = [
			message("old-action", "user"),
			message("triggering-action", "user"),
			...Array.from({ length: 24 }, (_, index) =>
				message(`response-${index}`, index === 11 ? "npc" : "ai"),
			),
		];

		expect(selectRecentTranscriptContext(messages)).toEqual(messages.slice(1));
	});

	it("keeps a complete recent exchange when the row boundary already starts at its action", () => {
		const messages = [
			message("older-action", "user"),
			message("older-reply", "ai"),
			message("recent-action", "user"),
			...Array.from({ length: 23 }, (_, index) =>
				message(`recent-response-${index}`, index === 11 ? "npc" : "ai"),
			),
		];

		expect(selectRecentTranscriptContext(messages)).toEqual(messages.slice(2));
	});

	it("includes a system action when it prompted the first response in the window", () => {
		const messages = [
			message("previous-action", "user"),
			message("system-action", "system"),
			...Array.from({ length: 24 }, (_, index) =>
				message(`system-response-${index}`, index === 11 ? "npc" : "ai"),
			),
		];

		expect(selectRecentTranscriptContext(messages)).toEqual(messages.slice(1));
	});
});