/*
  Warnings:

  - A unique constraint covering the columns `[activeRequestId]` on the table `Campaign` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "Campaign" ADD COLUMN "activeRequestAt" DATETIME;
ALTER TABLE "Campaign" ADD COLUMN "activeRequestId" TEXT;
ALTER TABLE "Campaign" ADD COLUMN "memorySummary" TEXT;
ALTER TABLE "Campaign" ADD COLUMN "memoryUpdatedAt" DATETIME;

-- CreateIndex
CREATE UNIQUE INDEX "Campaign_activeRequestId_key" ON "Campaign"("activeRequestId");
