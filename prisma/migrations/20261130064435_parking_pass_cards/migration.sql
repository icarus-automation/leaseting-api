-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditAction" ADD VALUE 'MEMBER_PERMISSIONS_CHANGED';
ALTER TYPE "AuditAction" ADD VALUE 'PARKING_PASS_CARD_LINKED';
ALTER TYPE "AuditAction" ADD VALUE 'PARKING_PASS_CARD_UNLINKED';

-- AlterTable
ALTER TABLE "members" ADD COLUMN     "granted_permissions" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "parking_passes" ADD COLUMN     "card_uid" TEXT;

-- AlterTable
ALTER TABLE "parking_sessions" ADD COLUMN     "pass_id" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "parking_passes_organization_id_card_uid_key" ON "parking_passes"("organization_id", "card_uid");

-- CreateIndex
CREATE INDEX "parking_sessions_pass_id_idx" ON "parking_sessions"("pass_id");

-- AddForeignKey
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_pass_id_fkey" FOREIGN KEY ("pass_id") REFERENCES "parking_passes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
