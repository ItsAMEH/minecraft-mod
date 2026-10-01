-- CreateTable
CREATE TABLE "NarrativeSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "notoriety" INTEGER NOT NULL DEFAULT 0,
    "level" INTEGER NOT NULL DEFAULT 1,
    "ledgerVersion" INTEGER NOT NULL DEFAULT 0,
    "worldStateJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PinnedFactRow" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    CONSTRAINT "PinnedFactRow_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "NarrativeSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "LedgerEntryRow" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "timestampTick" INTEGER NOT NULL,
    "summary" TEXT NOT NULL,
    "involvedEntities" JSONB NOT NULL,
    "confidence" REAL NOT NULL,
    CONSTRAINT "LedgerEntryRow_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "NarrativeSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TurnRow" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "tick" INTEGER NOT NULL,
    "tokenEstimate" INTEGER NOT NULL,
    "resultJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TurnRow_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "NarrativeSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "EventCooldownRow" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "readyAtSeconds" REAL NOT NULL,
    CONSTRAINT "EventCooldownRow_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "NarrativeSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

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
