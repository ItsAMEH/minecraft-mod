ALTER TABLE "NarrativeSession"
ADD COLUMN "pacingState" JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE "TurnRow"
ADD COLUMN "status" TEXT NOT NULL DEFAULT 'OK',
ADD COLUMN "statWarnings" JSONB NOT NULL DEFAULT '[]'::jsonb;
