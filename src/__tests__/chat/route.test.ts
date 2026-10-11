// src/__tests__/chat/route.test.ts
/** Covers the Campaign chat boundary between RAG retrieval, event evaluation, and Gemini narration. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	findCampaign: vi.fn(),
	updateCampaignMany: vi.fn(),
	updateCampaign: vi.fn(),
	pooledTransaction: vi.fn(),
	unpooledTransaction: vi.fn(),
	createNarrativeSession: vi.fn(),
	retrieveRelevantHistory: vi.fn(),
	retrieveRelevantFacts: vi.fn(),
	previewDynamicEvent: vi.fn(),
	commitDynamicEventEvaluation: vi.fn(),
	generateGeminiContentWithFallback: vi.fn(),
}));

vi.mock("next-auth", () => ({
	getServerSession: async () => ({ user: { id: "HOST" } }),
}));

vi.mock("@/lib/ai/gemini", () => ({
	generateGeminiContentWithFallback: mocks.generateGeminiContentWithFallback,
}));

vi.mock("@/lib/auth", () => ({ authOptions: {} }));

vi.mock("@/lib/prisma", () => ({
	prisma: {
		campaign: {
			findFirst: mocks.findCampaign,
			updateMany: mocks.updateCampaignMany,
			update: mocks.updateCampaign,
		},
		narrativeSession: { create: mocks.createNarrativeSession },
		$transaction: mocks.pooledTransaction,
	},
	prismaUnpooled: { $transaction: mocks.unpooledTransaction },
}));

vi.mock("@/lib/ai/memoryRetrieval", () => ({
	retrieveRelevantHistory: mocks.retrieveRelevantHistory,
	retrieveRelevantFacts: mocks.retrieveRelevantFacts,
}));

vi.mock("@/lib/ai/persistFacts", () => ({
	embedCampaignFacts: async () => [],
	persistCampaignFacts: async () => undefined,
}));

vi.mock("@/lib/narrative/server/container", () => ({
	getDirector: async () => ({
		previewDynamicEvent: mocks.previewDynamicEvent,
		commitDynamicEventEvaluation: mocks.commitDynamicEventEvaluation,
	}),
}));

import { POST } from "@/app/api/chat/route";
import { serializePlayerInputTranscript } from "@/lib/ai/playerInput";

const transactionClient = {
	message: { create: vi.fn(async () => ({})) },
	campaign: {
		update: vi.fn(async () => ({})),
		updateMany: vi.fn(async () => ({ count: 1 })),
	},
	character: { findUnique: vi.fn(async () => null) },
};

function structuredResponse(segments: Array<{ type: "narration" | "npc"; speakerName: string; text: string }>) {
	return {
		text: JSON.stringify({
			segments,
			characterStatus: { state: "Healthy", str: 50, dex: 50, end: 50, tal: 50, inventory: "Empty" },
			campaignMemory: "",
			loot: { items: [], currency: [] },
			factLedger: { newFacts: [], resolvedFactIds: [] },
		}),
	};
}

describe("Campaign chat narrative integration", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.stubEnv("GEMINI_API_KEY", "test-gemini-key");
		vi.stubEnv("GEMINI_MODEL", "gemini-3.5-flash-lite");
		const campaign = {
			id: "CAMPAIGN_A",
			hostId: "HOST",
			narrativeSessionId: "SESSION_A",
			current_setting: "The Copper Coast",
			genre: null,
			plot: null,
			memorySummary: null,
			encounterState: "OUT_OF_COMBAT",
			currentTurnIndex: 0,
			encounterParticipants: [],
			messages: [
				{
					id: "PREVIOUS_PLAYER",
					role: "user",
					content: "I wake up.",
					speakerName: null,
					timestamp: new Date("2026-09-30T00:00:00.000Z"),
				},
				{
					id: "PREVIOUS_NPC",
					role: "npc",
					content: "Good morning.",
					speakerName: "Lirael",
					timestamp: new Date("2026-09-30T00:00:01.000Z"),
				},
			],
			characters: [{
				id: "CHARACTER_A",
				name: "Mira",
				class: "Ranger",
				level: 4,
				userId: "PLAYER",
				hp_current: 10,
				hp_max: 10,
				armor_class: 10,
				strength: 10,
				dexterity: 10,
				constitution: 10,
				intelligence: 10,
				wisdom: 10,
				charisma: 10,
				inventoryItems: [],
				currency: null,
			}],
			facts: [{
				id: "FACT_RAG",
				what: "Mira met a masked navigator.",
				who: ["Mira", "masked navigator"],
				whenLabel: "yesterday",
				whereLabel: "the harbor",
				why: "the navigator offered a warning",
				createdAt: new Date("2026-09-30T00:00:00.000Z"),
				embedding: null,
			}],
		};
		mocks.findCampaign.mockResolvedValue(campaign);
		mocks.updateCampaignMany.mockResolvedValue({ count: 1 });
		mocks.updateCampaign.mockResolvedValue(campaign);
		mocks.createNarrativeSession.mockResolvedValue({ id: "SESSION_A" });
		mocks.retrieveRelevantHistory.mockResolvedValue(["NPC Lirael: I'm glad you slept well."]);
		mocks.retrieveRelevantFacts.mockResolvedValue([
			"[[FACT:FACT_RAG]] Mira met a masked navigator.",
		]);
		mocks.previewDynamicEvent.mockResolvedValue({
			event: {
				id: "OMEN",
				promptFragment: "A bell rings from beneath the harbor.",
			},
			pacing: {},
			action: "DELIVER",
			ledgerVersion: 0,
		});
		mocks.unpooledTransaction.mockImplementation(
			async (operation: (client: typeof transactionClient) => Promise<unknown>) => operation(transactionClient),
		);
		mocks.pooledTransaction.mockImplementation(
			async (operation: (client: typeof transactionClient) => Promise<unknown>) => operation(transactionClient),
		);
		mocks.generateGeminiContentWithFallback.mockResolvedValue(structuredResponse([
			{ type: "narration", speakerName: "", text: "A bell rings beneath the harbor." },
		]));
	});

	it("forwards party level and retrieved facts, then includes the event cue for a system turn", async () => {
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "Advance the scene.", role: "system" }),
		});

		const response = await POST(request);
		const streamText = await response.text();

		expect(response.status).toBe(200);
		expect(streamText).toContain("The Dungeon Master is composing a response...");
		expect(streamText).toContain("Response validated. Preparing campaign updates...");
		expect(mocks.previewDynamicEvent).toHaveBeenCalledWith(
			expect.objectContaining({ sessionId: "SESSION_A", tick: 1 }),
			expect.objectContaining({ entities: expect.arrayContaining(["Mira", "masked navigator"]) }),
			expect.objectContaining({ level: 4, activeFactIds: ["FACT_RAG"] }),
		);
		expect(mocks.commitDynamicEventEvaluation).toHaveBeenCalledTimes(1);
		expect(mocks.generateGeminiContentWithFallback).toHaveBeenCalledTimes(1);
		const generationRequest = mocks.generateGeminiContentWithFallback.mock.calls[0][1];
		expect(generationRequest.config.responseMimeType).toBe("application/json");
		expect(generationRequest.config.responseJsonSchema).toMatchObject({ type: "object" });
		expect(generationRequest.config.systemInstruction).toContain(
			"A bell rings from beneath the harbor.",
		);
		expect(mocks.retrieveRelevantFacts).toHaveBeenCalledTimes(1);
		expect(generationRequest.config.systemInstruction).toContain("## Retrieved Context");
		expect(generationRequest.config.systemInstruction).toContain(
			"NPC Lirael: I'm glad you slept well.",
		);
		expect(generationRequest.config.systemInstruction).toContain(
			"Mira met a masked navigator.",
		);
	});

	it("persists named NPC dialogue as a separate speaker message", async () => {
		mocks.generateGeminiContentWithFallback.mockResolvedValue(structuredResponse([
			{ type: "narration", speakerName: "", text: "The cabin door swings open." },
			{ type: "npc", speakerName: "Captain Vela", text: "Hold your fire!" },
			{ type: "narration", speakerName: "", text: "The crew lowers their weapons." },
		]));
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "I look toward the captain." }),
		});

		const response = await POST(request);
		const streamText = await response.text();

		expect(response.status).toBe(200);
		expect(mocks.unpooledTransaction).toHaveBeenCalledTimes(1);
		expect(mocks.unpooledTransaction).toHaveBeenCalledWith(expect.any(Function), {
			maxWait: 10_000,
			timeout: 20_000,
		});
		expect(mocks.pooledTransaction).not.toHaveBeenCalled();
		expect(transactionClient.message.create).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				data: expect.objectContaining({ role: "user", senderUserId: "HOST" }),
			}),
		);
		expect(transactionClient.message.create).toHaveBeenCalledTimes(4);
		expect(transactionClient.message.create).toHaveBeenNthCalledWith(
			3,
			expect.objectContaining({
				data: expect.objectContaining({
					role: "npc",
					speakerName: "Captain Vela",
					content: "Hold your fire!",
				}),
			}),
		);
		expect(streamText).toContain('"speakerName":"Captain Vela"');
	});

	it("keeps retrying invalid structured output until a valid ordered response is produced", async () => {
		mocks.generateGeminiContentWithFallback
			.mockResolvedValueOnce({ text: "{\"segments\":[]}" })
			.mockResolvedValueOnce(structuredResponse([
			{ type: "narration", speakerName: "", text: "She walks back to the bed." },
			{ type: "npc", speakerName: "I'll", text: "I'm glad you slept well, Rin." },
			{ type: "narration", speakerName: "", text: "You say, I slept great!" },
			{ type: "npc", speakerName: "You", text: "I slept great!" },
			]))
			.mockResolvedValue(structuredResponse([
				{ type: "narration", speakerName: "", text: "She walks back to the bed." },
				{ type: "npc", speakerName: "Lirael", text: "I'm glad you slept well, Rin." },
				{ type: "narration", speakerName: "", text: "She gives a small, relieved smile." },
			]));
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "Continue the scene." }),
		});

		const response = await POST(request);
		const streamText = await response.text();

		expect(response.status).toBe(200);
		expect(mocks.generateGeminiContentWithFallback).toHaveBeenCalledTimes(3);
		expect(mocks.generateGeminiContentWithFallback.mock.calls[1][1].config.systemInstruction)
			.toContain("CORRECTION REQUIRED");
		expect(mocks.generateGeminiContentWithFallback.mock.calls[2][1].config.systemInstruction)
			.toContain("CORRECTION REQUIRED (attempt 2)");
		expect(transactionClient.message.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ role: "npc", speakerName: "Lirael", content: "I'm glad you slept well, Rin." }),
			}),
		);
		expect(transactionClient.message.create).not.toHaveBeenCalledWith(
			expect.objectContaining({ data: expect.objectContaining({ role: "ai", content: expect.stringContaining("You say,") }) }),
		);
		expect(streamText).toContain('"speakerName":"Lirael"');
		expect(streamText).not.toContain('"speakerName":"You"');
	});

	it("keeps action, private thought, and spoken dialogue distinct without echoing player speech", async () => {
		const playerInput = {
			action: 'I unfold the note marked "Leave before dawn."',
			thought: "Could the guard already know?",
			dialogue: "I will stay here.",
		};
		mocks.generateGeminiContentWithFallback.mockResolvedValue(structuredResponse([
			{ type: "narration", speakerName: "", text: "The guard studies your face, then lowers the lantern." },
		]));
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: playerInput.action, playerInput }),
		});

		const response = await POST(request);
		const streamText = await response.text();
		const generationRequest = mocks.generateGeminiContentWithFallback.mock.calls[0][1];
		const currentUserTurn = generationRequest.contents.at(-1);

		expect(response.status).toBe(200);
		expect(currentUserTurn?.parts[0].text).toContain(JSON.stringify(playerInput));
		expect(currentUserTurn?.parts[0].text).not.toContain(playerInput.action + "\n\n" + playerInput.action);
		expect(generationRequest.config.systemInstruction).toContain("quoted text inside action is still action text");
		expect(generationRequest.config.systemInstruction).toContain("NPCs cannot hear, read, or know it");
		expect(generationRequest.config.systemInstruction).not.toContain(playerInput.dialogue);
		expect(mocks.retrieveRelevantFacts).toHaveBeenCalledWith(
			expect.any(Array),
			`Action:\n${playerInput.action}\n\nSpoken dialogue:\n${playerInput.dialogue}`,
			expect.any(Object),
		);
		expect(mocks.previewDynamicEvent.mock.calls[0][0]).toMatchObject({
			rawText: `Action:\n${playerInput.action}\n\nSpoken dialogue:\n${playerInput.dialogue}`,
		});
		expect(transactionClient.message.create).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				data: expect.objectContaining({
					role: "user",
					content: serializePlayerInputTranscript(playerInput),
				}),
			}),
		);
		expect(transactionClient.message.create).toHaveBeenCalledTimes(2);
		expect(streamText).not.toContain("I will stay here");
		expect(streamText).not.toContain("You say");
	});

	it("normalizes legacy untyped text as action instead of inferring dialogue from quotes", async () => {
		const legacyText = 'I open the case labeled "Keep Out".';
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: legacyText }),
		});

		const response = await POST(request);
		await response.text();
		const generationRequest = mocks.generateGeminiContentWithFallback.mock.calls[0][1];

		expect(response.status).toBe(200);
		expect(generationRequest.contents.at(-1)?.parts[0].text).toContain(
			JSON.stringify({ action: legacyText, thought: "", dialogue: "" }),
		);
		expect(transactionClient.message.create).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				data: expect.objectContaining({
					content: serializePlayerInputTranscript({ action: legacyText, thought: "", dialogue: "" }),
				}),
			}),
		);
	});

	it("rejects malformed and empty typed player input", async () => {
		for (const playerInput of [
			{ action: "", thought: "", dialogue: "" },
			{ action: "I wait.", thought: "", dialogue: "", extra: "unexpected" },
			{ action: 42, thought: "", dialogue: "" },
		]) {
			const response = await POST(new Request("http://localhost/api/chat", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "", playerInput }),
			}));
			expect(response.status).toBe(400);
		}
		expect(mocks.findCampaign).not.toHaveBeenCalled();
	});

	it("retries provider failures with backoff until a valid response is produced", async () => {
		mocks.generateGeminiContentWithFallback
			.mockRejectedValueOnce(new Error("provider unavailable"))
			.mockResolvedValue(structuredResponse([
				{ type: "narration", speakerName: "", text: "The harbor bell sounds." },
			]));
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "Continue the scene." }),
		});

		const response = await POST(request);
		const streamText = await response.text();

		expect(response.status).toBe(200);
		expect(streamText).toContain("Retrying in 250ms");
		expect(streamText).toContain("The harbor bell sounds.");
		expect(mocks.generateGeminiContentWithFallback).toHaveBeenCalledTimes(2);
		expect(transactionClient.message.create).toHaveBeenCalled();
	});

	it("stops immediately when Gemini rejects the request as invalid", async () => {
		mocks.generateGeminiContentWithFallback.mockRejectedValueOnce(
			new Error('{"error":{"code":400,"message":"Request contains an invalid argument.","status":"INVALID_ARGUMENT"}}'),
		);
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "Continue the scene." }),
		});

		const response = await POST(request);
		const streamText = await response.text();

		expect(response.status).toBe(200);
		expect(streamText).toContain("The AI service rejected this request configuration.");
		expect(streamText).not.toContain("Retrying in");
		expect(mocks.generateGeminiContentWithFallback).toHaveBeenCalledTimes(1);
		expect(transactionClient.message.create).not.toHaveBeenCalled();
	});

	it("releases the campaign lease when retrieval fails before streaming starts", async () => {
		mocks.retrieveRelevantFacts.mockRejectedValueOnce(new Error("retrieval unavailable"));
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "Continue the scene." }),
		});

		const response = await POST(request);

		expect(response.status).toBe(503);
		expect(await response.json()).toEqual({ error: "Campaign context could not be prepared." });
		expect(mocks.updateCampaignMany).toHaveBeenLastCalledWith({
			where: { id: "CAMPAIGN_A", activeRequestId: expect.any(String) },
			data: { activeRequestId: null, activeRequestAt: null },
		});
		expect(mocks.generateGeminiContentWithFallback).not.toHaveBeenCalled();
	});

	it("cleans up and rejects the request if its initial lease refresh loses ownership", async () => {
		mocks.updateCampaignMany
			.mockResolvedValueOnce({ count: 1 })
			.mockResolvedValueOnce({ count: 0 })
			.mockResolvedValueOnce({ count: 0 });
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "Continue the scene." }),
		});

		const response = await POST(request);

		expect(response.status).toBe(409);
		expect(await response.json()).toEqual({ error: "This campaign response was superseded by a newer request." });
		expect(mocks.updateCampaignMany).toHaveBeenCalledTimes(3);
		expect(mocks.generateGeminiContentWithFallback).not.toHaveBeenCalled();
	});

	it("does not persist if the campaign request lease is lost before commit", async () => {
		transactionClient.campaign.updateMany.mockResolvedValueOnce({ count: 0 });
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "Continue the scene." }),
		});

		const response = await POST(request);
		const streamText = await response.text();

		expect(response.status).toBe(200);
		expect(streamText).toContain("event: error");
		expect(transactionClient.message.create).not.toHaveBeenCalled();
	});

	it("stops retrying and does not persist after the client disconnects", async () => {
		mocks.generateGeminiContentWithFallback
			.mockResolvedValueOnce({ text: "{\"segments\":[]}" })
			.mockImplementation(() => new Promise(() => undefined));
		const abortController = new AbortController();
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "Continue the scene." }),
			signal: abortController.signal,
		});

		const response = await POST(request);
		const reader = response.body?.getReader();
		expect(reader).toBeDefined();
		await reader?.read();
		for (let attempt = 0; attempt < 50 && mocks.generateGeminiContentWithFallback.mock.calls.length < 2; attempt += 1) {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		expect(mocks.generateGeminiContentWithFallback).toHaveBeenCalledTimes(2);

		abortController.abort();
		await reader?.read();

		expect(mocks.generateGeminiContentWithFallback).toHaveBeenCalledTimes(2);
		expect(transactionClient.message.create).not.toHaveBeenCalled();
	});
});