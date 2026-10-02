import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getServerSession: vi.fn(),
	findCampaign: vi.fn(),
}));

vi.mock("next-auth", () => ({ getServerSession: mocks.getServerSession }));
vi.mock("@/lib/auth", () => ({ authOptions: {} }));
vi.mock("@/lib/prisma", () => ({ prisma: { campaign: { findUnique: mocks.findCampaign } } }));

import { GET } from "@/app/api/admin/campaigns/[campaignId]/messages/route";

describe("admin campaign conversation GET", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("requires an authenticated session", async () => {
		mocks.getServerSession.mockResolvedValue(null);

		const response = await GET(new Request("http://localhost/api/admin/campaigns/CAMPAIGN_A/messages"), {
			params: Promise.resolve({ campaignId: "CAMPAIGN_A" }),
		});

		expect(response.status).toBe(401);
		expect(mocks.findCampaign).not.toHaveBeenCalled();
	});

	it("hides the transcript endpoint from non-admin users", async () => {
		mocks.getServerSession.mockResolvedValue({ user: { id: "PLAYER", isAdmin: false } });

		const response = await GET(new Request("http://localhost/api/admin/campaigns/CAMPAIGN_A/messages"), {
			params: Promise.resolve({ campaignId: "CAMPAIGN_A" }),
		});

		expect(response.status).toBe(404);
		expect(mocks.findCampaign).not.toHaveBeenCalled();
	});

	it("returns the full transcript ordered oldest first for admins", async () => {
		const messages = [
			{ id: "MESSAGE_1", role: "user", content: "First", speakerName: null, timestamp: new Date("2026-10-01T00:00:00.000Z") },
			{ id: "MESSAGE_2", role: "ai", content: "Second", speakerName: null, timestamp: new Date("2026-10-01T00:00:01.000Z") },
		];
		mocks.getServerSession.mockResolvedValue({ user: { id: "ADMIN", isAdmin: true } });
		mocks.findCampaign.mockResolvedValue({ name: "The Copper Coast", messages });

		const response = await GET(new Request("http://localhost/api/admin/campaigns/CAMPAIGN_A/messages"), {
			params: Promise.resolve({ campaignId: "CAMPAIGN_A" }),
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			campaignName: "The Copper Coast",
			messages: messages.map((message) => ({ ...message, timestamp: message.timestamp.toISOString() })),
		});
		expect(mocks.findCampaign).toHaveBeenCalledWith(expect.objectContaining({
			where: { id: "CAMPAIGN_A" },
			select: expect.objectContaining({
				messages: expect.objectContaining({ orderBy: { timestamp: "asc" } }),
			}),
		}));
	});
});