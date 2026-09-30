/*
  Warnings:

  - Added the required column `ownerId` to the `NarrativeSession` table without a default value. This is not possible if the table is not empty.

*/
-- RedefineTables
PRAGMA defer_foreign_keys=ON;
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_NarrativeSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "ownerId" TEXT NOT NULL,
    "notoriety" INTEGER NOT NULL DEFAULT 0,
    "level" INTEGER NOT NULL DEFAULT 1,
    "ledgerVersion" INTEGER NOT NULL DEFAULT 0,
    "worldStateJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "NarrativeSession_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_NarrativeSession" ("createdAt", "id", "ledgerVersion", "level", "notoriety", "updatedAt", "worldStateJson") SELECT "createdAt", "id", "ledgerVersion", "level", "notoriety", "updatedAt", "worldStateJson" FROM "NarrativeSession";
DROP TABLE "NarrativeSession";
ALTER TABLE "new_NarrativeSession" RENAME TO "NarrativeSession";
CREATE INDEX "NarrativeSession_ownerId_idx" ON "NarrativeSession"("ownerId");
PRAGMA foreign_keys=ON;
PRAGMA defer_foreign_keys=OFF;
