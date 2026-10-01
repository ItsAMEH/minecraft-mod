-- CreateTable
CREATE TABLE "CampaignFact" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "campaignId" TEXT NOT NULL,
    "what" TEXT NOT NULL,
    "who" JSONB NOT NULL,
    "whenLabel" TEXT NOT NULL,
    "whereLabel" TEXT NOT NULL,
    "why" TEXT NOT NULL,
    "permanent" BOOLEAN NOT NULL DEFAULT false,
    "supersedesId" TEXT,
    "resolvedAt" DATETIME,
    "embedding" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CampaignFact_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "CampaignFact_campaignId_resolvedAt_idx" ON "CampaignFact"("campaignId", "resolvedAt");
