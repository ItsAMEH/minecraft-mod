-- CreateTable
CREATE TABLE "EncounterParticipant" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    CONSTRAINT "EncounterParticipant_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "EncounterParticipant_characterId_fkey" FOREIGN KEY ("characterId") REFERENCES "Character" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Campaign" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "current_setting" TEXT,
    "genre" TEXT,
    "plot" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "encounterState" TEXT NOT NULL DEFAULT 'OUT_OF_COMBAT',
    "currentTurnIndex" INTEGER NOT NULL DEFAULT 0,
    "roundNumber" INTEGER NOT NULL DEFAULT 0,
    "inviteCode" TEXT NOT NULL,
    "hostId" TEXT,
    CONSTRAINT "Campaign_hostId_fkey" FOREIGN KEY ("hostId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Campaign" ("current_setting", "genre", "hostId", "id", "inviteCode", "name", "plot", "status") SELECT "current_setting", "genre", "hostId", "id", "inviteCode", "name", "plot", "status" FROM "Campaign";
DROP TABLE "Campaign";
ALTER TABLE "new_Campaign" RENAME TO "Campaign";
CREATE UNIQUE INDEX "Campaign_inviteCode_key" ON "Campaign"("inviteCode");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;

-- CreateIndex
CREATE INDEX "EncounterParticipant_campaignId_isActive_turnOrder_idx" ON "EncounterParticipant"("campaignId", "isActive", "turnOrder");
