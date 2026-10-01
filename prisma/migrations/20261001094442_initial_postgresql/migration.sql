-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "username" TEXT NOT NULL,
    "email" TEXT,
    "emailVerified" TIMESTAMP(3),
    "image" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "current_setting" TEXT,
    "genre" TEXT,
    "plot" TEXT,
    "backgroundDataUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "encounterState" TEXT NOT NULL DEFAULT 'OUT_OF_COMBAT',
    "currentTurnIndex" INTEGER NOT NULL DEFAULT 0,
    "roundNumber" INTEGER NOT NULL DEFAULT 0,
    "memorySummary" TEXT,
    "memoryUpdatedAt" TIMESTAMP(3),
    "activeRequestId" TEXT,
    "activeRequestAt" TIMESTAMP(3),
    "inviteCode" TEXT NOT NULL,
    "hostId" TEXT,
    "narrativeSessionId" TEXT,

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Character" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "name" TEXT NOT NULL,
    "class" TEXT NOT NULL,
    "description" TEXT,
    "portraitPrompt" TEXT,
    "portraitDataUrl" TEXT,
    "level" INTEGER NOT NULL DEFAULT 1,
    "hp_max" INTEGER NOT NULL,
    "hp_current" INTEGER NOT NULL,
    "armor_class" INTEGER NOT NULL,
    "strength" INTEGER NOT NULL,
    "dexterity" INTEGER NOT NULL,
    "constitution" INTEGER NOT NULL,
    "intelligence" INTEGER NOT NULL,
    "wisdom" INTEGER NOT NULL,
    "charisma" INTEGER NOT NULL,
    "userId" TEXT,
    "campaign_id" TEXT,

    CONSTRAINT "Character_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Item" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "baseValue" INTEGER NOT NULL DEFAULT 0,
    "statModifiers" JSONB NOT NULL DEFAULT '{}',
    "iconDataUrl" TEXT,

    CONSTRAINT "Item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryItem" (
    "id" TEXT NOT NULL,
    "characterId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "isEquipped" BOOLEAN NOT NULL DEFAULT false,
    "slot" TEXT,

    CONSTRAINT "InventoryItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EncounterParticipant" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "characterId" TEXT,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'CHARACTER',
    "dexterity" INTEGER NOT NULL,
    "initiative" INTEGER NOT NULL,
    "hp_current" INTEGER,
    "hp_max" INTEGER,
    "armor_class" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "turnOrder" INTEGER NOT NULL,

    CONSTRAINT "EncounterParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Currency" (
    "id" TEXT NOT NULL,
    "characterId" TEXT NOT NULL,
    "copper" INTEGER NOT NULL DEFAULT 0,
    "silver" INTEGER NOT NULL DEFAULT 0,
    "gold" INTEGER NOT NULL DEFAULT 0,
    "platinum" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "Currency_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "speakerName" TEXT,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "campaign_id" TEXT NOT NULL,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampaignFact" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "what" TEXT NOT NULL,
    "who" JSONB NOT NULL,
    "whenLabel" TEXT NOT NULL,
    "whereLabel" TEXT NOT NULL,
    "why" TEXT NOT NULL,
    "permanent" BOOLEAN NOT NULL DEFAULT false,
    "supersedesId" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "embedding" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignFact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "refresh_token" TEXT,
    "access_token" TEXT,
    "expires_at" INTEGER,
    "token_type" TEXT,
    "scope" TEXT,
    "id_token" TEXT,
    "session_state" TEXT,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "sessionToken" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerificationToken" (
    "identifier" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expires" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "NarrativeSession" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "notoriety" INTEGER NOT NULL DEFAULT 0,
    "level" INTEGER NOT NULL DEFAULT 1,
    "ledgerVersion" INTEGER NOT NULL DEFAULT 0,
    "nextEventEligibleAtSeconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "worldStateJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NarrativeSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PinnedFactRow" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "factId" TEXT NOT NULL,
    "what" TEXT NOT NULL,
    "who" JSONB NOT NULL,
    "whenLabel" TEXT NOT NULL,
    "whereLabel" TEXT NOT NULL,
    "why" TEXT NOT NULL,
    "priorityWeight" INTEGER NOT NULL,
    "permanent" BOOLEAN NOT NULL DEFAULT false,
    "createdTick" INTEGER NOT NULL,
    "supersedesId" TEXT,
    "embedding" JSONB,

    CONSTRAINT "PinnedFactRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerEntryRow" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "timestampTick" INTEGER NOT NULL,
    "summary" TEXT NOT NULL,
    "involvedEntities" JSONB NOT NULL,
    "sourceFactIds" JSONB NOT NULL DEFAULT '[]',
    "confidence" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "LedgerEntryRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TurnRow" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "tick" INTEGER NOT NULL,
    "tokenEstimate" INTEGER NOT NULL,
    "resultJson" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TurnRow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventCooldownRow" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "readyAtSeconds" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "EventCooldownRow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_activeRequestId_key" ON "Campaign"("activeRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_inviteCode_key" ON "Campaign"("inviteCode");

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_narrativeSessionId_key" ON "Campaign"("narrativeSessionId");

-- CreateIndex
CREATE UNIQUE INDEX "Item_name_key" ON "Item"("name");

-- CreateIndex
CREATE INDEX "InventoryItem_characterId_idx" ON "InventoryItem"("characterId");

-- CreateIndex
CREATE INDEX "InventoryItem_itemId_idx" ON "InventoryItem"("itemId");

-- CreateIndex
CREATE INDEX "InventoryItem_characterId_isEquipped_slot_idx" ON "InventoryItem"("characterId", "isEquipped", "slot");

-- CreateIndex
CREATE INDEX "EncounterParticipant_campaignId_isActive_turnOrder_idx" ON "EncounterParticipant"("campaignId", "isActive", "turnOrder");

-- CreateIndex
CREATE UNIQUE INDEX "Currency_characterId_key" ON "Currency"("characterId");

-- CreateIndex
CREATE INDEX "CampaignFact_campaignId_resolvedAt_idx" ON "CampaignFact"("campaignId", "resolvedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Account_provider_providerAccountId_key" ON "Account"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "Session_sessionToken_key" ON "Session"("sessionToken");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_token_key" ON "VerificationToken"("token");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationToken_identifier_token_key" ON "VerificationToken"("identifier", "token");

-- CreateIndex
CREATE INDEX "NarrativeSession_ownerId_idx" ON "NarrativeSession"("ownerId");

-- CreateIndex
CREATE INDEX "PinnedFactRow_sessionId_createdTick_idx" ON "PinnedFactRow"("sessionId", "createdTick");

-- CreateIndex
CREATE UNIQUE INDEX "PinnedFactRow_sessionId_factId_key" ON "PinnedFactRow"("sessionId", "factId");

-- CreateIndex
CREATE INDEX "LedgerEntryRow_sessionId_timestampTick_idx" ON "LedgerEntryRow"("sessionId", "timestampTick");

-- CreateIndex
CREATE INDEX "TurnRow_sessionId_tick_createdAt_idx" ON "TurnRow"("sessionId", "tick", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "EventCooldownRow_sessionId_eventId_key" ON "EventCooldownRow"("sessionId", "eventId");

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_hostId_fkey" FOREIGN KEY ("hostId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Campaign" ADD CONSTRAINT "Campaign_narrativeSessionId_fkey" FOREIGN KEY ("narrativeSessionId") REFERENCES "NarrativeSession"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Character" ADD CONSTRAINT "Character_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Character" ADD CONSTRAINT "Character_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EncounterParticipant" ADD CONSTRAINT "EncounterParticipant_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EncounterParticipant" ADD CONSTRAINT "EncounterParticipant_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Currency" ADD CONSTRAINT "Currency_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignFact" ADD CONSTRAINT "CampaignFact_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NarrativeSession" ADD CONSTRAINT "NarrativeSession_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PinnedFactRow" ADD CONSTRAINT "PinnedFactRow_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "NarrativeSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerEntryRow" ADD CONSTRAINT "LedgerEntryRow_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "NarrativeSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TurnRow" ADD CONSTRAINT "TurnRow_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "NarrativeSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventCooldownRow" ADD CONSTRAINT "EventCooldownRow_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "NarrativeSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
