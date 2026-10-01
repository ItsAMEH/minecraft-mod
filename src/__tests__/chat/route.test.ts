// src/__tests__/chat/route.test.ts
/** Covers the Campaign chat boundary between RAG retrieval, event evaluation, and Gemini narration. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	findCampaign: vi.fn(),
	updateCampaignMany: vi.fn(),
	updateCampaign: vi.fn(),
	transaction: vi.fn(),
	createNarrativeSession: vi.fn(),
	retrieveRelevantHistory: vi.fn(),
	retrieveRelevantFacts: vi.fn(),
	evaluateDynamicEvent: vi.fn(),
	createHuggingFaceChatStream: vi.fn(),
}));

vi.mock("next-auth", () => ({
	getServerSession: async () => ({ user: { id: "HOST" } }),
}));

vi.mock("@/lib/ai/huggingface", () => ({
	createHuggingFaceChatStream: mocks.createHuggingFaceChatStream,
	isHuggingFaceRateLimitError: (error: unknown) => error instanceof Error && error.message.includes("429"),
	shouldRetryHuggingFaceError: () => true,
	classifyHuggingFaceError: () => ({ message: "The Dungeon Master is temporarily unavailable.", status: 502 }),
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
		$transaction: mocks.transaction,
	},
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
	getDirector: async () => ({ evaluateDynamicEvent: mocks.evaluateDynamicEvent }),
}));

import { POST } from "@/app/api/chat/route";

const transactionClient = {
	message: { create: vi.fn(async () => ({})) },
	campaign: { update: vi.fn(async () => ({})) },
	character: { findUnique: vi.fn(async () => null) },
};

describe("Campaign chat narrative integration", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		vi.stubEnv("GEMINI_API_KEY", "test-gemini-key");
		vi.stubEnv("HF_TOKEN", "test-hf-token");
		vi.stubEnv("HF_MODEL", "test-hf-model");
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
		mocks.evaluateDynamicEvent.mockResolvedValue({
			id: "OMEN",
			promptFragment: "A bell rings from beneath the harbor.",
		});
		mocks.transaction.mockImplementation(
			async (operation: (client: typeof transactionClient) => Promise<unknown>) => operation(transactionClient),
		);
		async function* responseChunks(): AsyncGenerator<string> {
			yield "A bell rings beneath the harbor.";
		}
		mocks.createHuggingFaceChatStream.mockResolvedValue(responseChunks());
	});

	it("forwards party level and retrieved facts, then includes the event cue for a system turn", async () => {
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "Advance the scene.", role: "system" }),
		});

		const response = await POST(request);
		await response.text();

		expect(response.status).toBe(200);
		expect(mocks.evaluateDynamicEvent).toHaveBeenCalledWith(
			expect.objectContaining({ sessionId: "SESSION_A", tick: 1 }),
			expect.objectContaining({ entities: expect.arrayContaining(["Mira", "masked navigator"]) }),
			expect.objectContaining({ level: 4, activeFactIds: ["FACT_RAG"] }),
		);
		expect(mocks.createHuggingFaceChatStream).toHaveBeenCalledTimes(1);
		expect(mocks.createHuggingFaceChatStream.mock.calls[0][0].model).toBe("test-hf-model");
		expect(mocks.createHuggingFaceChatStream.mock.calls[0][0].messages[0].role).toBe("system");
		expect(mocks.createHuggingFaceChatStream.mock.calls[0][0].messages[0].content).toContain(
			"A bell rings from beneath the harbor.",
		);
		expect(mocks.retrieveRelevantFacts).toHaveBeenCalledTimes(1);
		expect(mocks.createHuggingFaceChatStream.mock.calls[0][0].messages[0].content).toContain("## Retrieved Context");
		expect(mocks.createHuggingFaceChatStream.mock.calls[0][0].messages[0].content).toContain(
			"NPC Lirael: I'm glad you slept well.",
		);
		expect(mocks.createHuggingFaceChatStream.mock.calls[0][0].messages[0].content).toContain(
			"Mira met a masked navigator.",
		);
	});

	it("persists named NPC dialogue as a separate speaker message", async () => {
		async function* responseChunks(): AsyncGenerator<string> {
			yield "The cabin door swings open.\n\n[[NPC_DIALOGUE: Captain Vela]]Hold your fire![[/NPC_DIALOGUE]]\n\nThe crew lowers their weapons.";
		}
		mocks.createHuggingFaceChatStream.mockResolvedValue(responseChunks());
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "I look toward the captain." }),
		});

		const response = await POST(request);
		const streamText = await response.text();

		expect(response.status).toBe(200);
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

	it("resolves a first-person speaker label to the prior NPC and folds You echoes into narration", async () => {
		async function* responseChunks(): AsyncGenerator<string> {
			yield "She walks back to the bed.\n\n[[NPC_DIALOGUE: I'll]]I'm glad you slept well, Rin.[[/NPC_DIALOGUE]]\n\nYou say, [[NPC_DIALOGUE: You]]I slept great![[/NPC_DIALOGUE]]";
		}
		mocks.createHuggingFaceChatStream.mockResolvedValue(responseChunks());
		const request = new Request("http://localhost/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", message: "Continue the scene." }),
		});

		const response = await POST(request);
		const streamText = await response.text();

		expect(response.status).toBe(200);
		expect(transactionClient.message.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ role: "npc", speakerName: "Lirael", content: "I'm glad you slept well, Rin." }),
			}),
		);
		expect(transactionClient.message.create).toHaveBeenCalledWith(
			expect.objectContaining({
				data: expect.objectContaining({ role: "ai", content: "You say, I slept great!" }),
			}),
		);
		expect(streamText).not.toContain('"speakerName":"You"');
	});
});