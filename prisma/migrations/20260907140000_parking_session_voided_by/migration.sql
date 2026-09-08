-- The admin who voided an open stay. Nullable because every row written before
-- Phase 2B, and every stay that was never voided, has no actor to name.
ALTER TABLE "parking_sessions" ADD COLUMN "voided_by_id" TEXT;

-- CreateIndex
CREATE INDEX "parking_sessions_voided_by_id_idx" ON "parking_sessions"("voided_by_id");

-- AddForeignKey
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_voided_by_id_fkey" FOREIGN KEY ("voided_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
