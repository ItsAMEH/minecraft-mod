-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_Campaign" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "memoryUpdatedAt" DATETIME,
    "activeRequestId" TEXT,
    "activeRequestAt" DATETIME,
    "inviteCode" TEXT NOT NULL,
    "hostId" TEXT,
    "narrativeSessionId" TEXT,
    CONSTRAINT "Campaign_hostId_fkey" FOREIGN KEY ("hostId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Campaign_narrativeSessionId_fkey" FOREIGN KEY ("narrativeSessionId") REFERENCES "NarrativeSession" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
INSERT INTO "new_Campaign" ("activeRequestAt", "activeRequestId", "backgroundDataUrl", "currentTurnIndex", "current_setting", "encounterState", "genre", "hostId", "id", "inviteCode", "memorySummary", "memoryUpdatedAt", "name", "plot", "roundNumber", "status") SELECT "activeRequestAt", "activeRequestId", "backgroundDataUrl", "currentTurnIndex", "current_setting", "encounterState", "genre", "hostId", "id", "inviteCode", "memorySummary", "memoryUpdatedAt", "name", "plot", "roundNumber", "status" FROM "Campaign";
DROP TABLE "Campaign";
ALTER TABLE "new_Campaign" RENAME TO "Campaign";
CREATE UNIQUE INDEX "Campaign_activeRequestId_key" ON "Campaign"("activeRequestId");
CREATE UNIQUE INDEX "Campaign_inviteCode_key" ON "Campaign"("inviteCode");
CREATE UNIQUE INDEX "Campaign_narrativeSessionId_key" ON "Campaign"("narrativeSessionId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
