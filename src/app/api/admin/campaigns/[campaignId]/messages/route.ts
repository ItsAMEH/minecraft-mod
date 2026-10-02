/** Admin-only read endpoint for a campaign's complete chronological transcript. */
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

type CampaignMessagesRouteContext = {
	params: Promise<{ campaignId: string }>;
};

/**
 * Returns the complete campaign transcript to an authenticated admin.
 * @param _request Request object; no request body is used.
 * @param context Dynamic route parameters containing campaignId.
 * @returns Campaign name and all messages ordered oldest first.
 * @sideEffects Reads one campaign and all its message rows from PostgreSQL.
 */
export async function GET(_request: Request, context: CampaignMessagesRouteContext): Promise<NextResponse> {
	const session = await getServerSession(authOptions);
	if (!session?.user?.id) {
		return NextResponse.json({ error: "You must be signed in." }, { status: 401 });
	}
	if (!session.user.isAdmin) {
		return NextResponse.json({ error: "Not found." }, { status: 404 });
	}

	const { campaignId } = await context.params;
	const campaign = await prisma.campaign.findUnique({
		where: { id: campaignId },
		select: {
			name: true,
			messages: {
				orderBy: { timestamp: "asc" },
				select: {
					id: true,
					role: true,
					content: true,
					speakerName: true,
					timestamp: true,
				},
			},
		},
	});

	if (!campaign) {
		return NextResponse.json({ error: "Not found." }, { status: 404 });
	}

	return NextResponse.json({ campaignName: campaign.name, messages: campaign.messages });
}