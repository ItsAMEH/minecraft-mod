import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getServerSession: vi.fn(),
	findCampaign: vi.fn(),
	updateCampaignMany: vi.fn(),
	unpooledTransaction: vi.fn(),
	generateGeminiContentWithFallback: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({
	prisma: {
		campaign: { findFirst: mocks.findCampaign, updateMany: mocks.updateCampaignMany },
		$transaction: vi.fn(),
	},
	prismaUnpooled: { $transaction: mocks.unpooledTransaction },
}));
vi.mock("@/lib/ai/gemini", () => ({ generateGeminiContentWithFallback: mocks.generateGeminiContentWithFallback }));

import { POST } from "@/app/api/session/initialize/route";

describe("session initialization on reconnect", () => {
	const returningCampaign = {
		id: "CAMPAIGN_A",
		hostId: "HOST_A",
		current_setting: "The Copper Coast",
		genre: null,
		plot: null,
		memorySummary: "Mira is tracking smugglers along the Copper Coast.",
		characters: [{
			id: "CHARACTER_A",
			userId: "PLAYER_A",
			name: "Mira",
			class: "Ranger",
			level: 4,
			strength: 10,
			dexterity: 10,
			constitution: 10,
			intelligence: 10,
			wisdom: 10,
			charisma: 10,
			inventoryItems: [],
			currency: null,
		}],
		messages: [{ role: "ai" }],
	};

	afterEach(() => {
		vi.clearAllMocks();
		vi.unstubAllEnvs();
	});

	it("returns the campaign recap for a returning player", async () => {
		vi.stubEnv("GEMINI_API_KEY", "test-key");
		mocks.getServerSession.mockResolvedValue({ user: { id: "PLAYER_A" } });
		mocks.findCampaign.mockResolvedValue(returningCampaign);

		const response = await POST(new Request("http://localhost/api/session/initialize", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A" }),
		}));

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			mode: "recap",
			summary: returningCampaign.memorySummary,
			characterStatus: null,
			characterStats: { strength: 10, dexterity: 10, constitution: 10, intelligence: 10, wisdom: 10, charisma: 10 },
		});
		expect(mocks.generateGeminiContentWithFallback).not.toHaveBeenCalled();
	});

	it("can skip the recap when explicitly requested", async () => {
		vi.stubEnv("GEMINI_API_KEY", "test-key");
		mocks.getServerSession.mockResolvedValue({ user: { id: "PLAYER_A" } });
		mocks.findCampaign.mockResolvedValue(returningCampaign);

		const response = await POST(new Request("http://localhost/api/session/initialize", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A", skipRecap: true }),
		}));

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			mode: "ready",
			characterStatus: null,
			characterStats: { strength: 10, dexterity: 10, constitution: 10, intelligence: 10, wisdom: 10, charisma: 10 },
		});
		expect(mocks.generateGeminiContentWithFallback).not.toHaveBeenCalled();
	});

	it("validates structured opening output and persists only narrative text", async () => {
		vi.stubEnv("GEMINI_API_KEY", "test-key");
		mocks.getServerSession.mockResolvedValue({ user: { id: "PLAYER_A" } });
		mocks.findCampaign.mockResolvedValue({
			...returningCampaign,
			memorySummary: null,
			current_setting: null,
			messages: [],
		});
		mocks.updateCampaignMany.mockResolvedValue({ count: 1 });
		const tx = {
			message: { create: vi.fn() },
			campaign: { update: vi.fn() },
			character: { findUnique: vi.fn().mockResolvedValue(null) },
		};
		mocks.unpooledTransaction.mockImplementation(async (callback) => callback(tx));
		mocks.generateGeminiContentWithFallback.mockResolvedValue({
			text: JSON.stringify({
				segments: [
					{ type: "narration", speakerName: "", text: "Rain glitters across the harbor stones." },
					{ type: "npc", speakerName: "Mira", text: "We should move before the tide turns." },
				],
				characterStatus: { state: "Healthy", str: 50, dex: 50, end: 50, tal: 50, inventory: "Bow" },
				campaignMemory: "Mira arrives at the harbor.",
				loot: { items: [], currency: [] },
				factLedger: { newFacts: [], resolvedFactIds: [] },
			}),
		});

		const response = await POST(new Request("http://localhost/api/session/initialize", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ campaignId: "CAMPAIGN_A" }),
		}));

		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data).toMatchObject({
			mode: "opening",
			text: "Rain glitters across the harbor stones.\n\n**Mira:** We should move before the tide turns.",
			characterStatus: { state: "Healthy", str: 50, dex: 50, end: 50, tal: 50, inventory: "Bow" },
		});
		expect(data.text).not.toContain("factLedger");
		expect(mocks.generateGeminiContentWithFallback).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				config: expect.objectContaining({
					responseMimeType: "application/json",
					responseJsonSchema: expect.any(Object),
				}),
			}),
		);
		expect(tx.message.create).toHaveBeenCalledWith({
			data: {
				role: "ai",
				content: "Rain glitters across the harbor stones.\n\n**Mira:** We should move before the tide turns.",
				campaign_id: "CAMPAIGN_A",
			},
		});
	});
});