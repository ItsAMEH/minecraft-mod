-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_LedgerEntryRow" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "timestampTick" INTEGER NOT NULL,
    "summary" TEXT NOT NULL,
    "involvedEntities" JSONB NOT NULL,
    "sourceFactIds" JSONB NOT NULL DEFAULT [],
    "confidence" REAL NOT NULL,
    CONSTRAINT "LedgerEntryRow_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "NarrativeSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_LedgerEntryRow" ("confidence", "id", "involvedEntities", "sessionId", "summary", "timestampTick") SELECT "confidence", "id", "involvedEntities", "sessionId", "summary", "timestampTick" FROM "LedgerEntryRow";
DROP TABLE "LedgerEntryRow";
ALTER TABLE "new_LedgerEntryRow" RENAME TO "LedgerEntryRow";
CREATE INDEX "LedgerEntryRow_sessionId_timestampTick_idx" ON "LedgerEntryRow"("sessionId", "timestampTick");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
