-- AlterTable
ALTER TABLE "Message" ADD COLUMN     "senderUserId" TEXT;

-- CreateIndex
CREATE INDEX "Message_campaign_id_senderUserId_timestamp_idx" ON "Message"("campaign_id", "senderUserId", "timestamp");

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_senderUserId_fkey" FOREIGN KEY ("senderUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
