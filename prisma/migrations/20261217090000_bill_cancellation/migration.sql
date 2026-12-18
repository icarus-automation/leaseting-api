-- Bill cancellation replaces bill deletion: a cancelled bill stays on record with its
-- reason, who cancelled it, and when. Additive only. The new enum value is used by the
-- next migration, after this one commits.

-- AlterEnum
ALTER TYPE "BillStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE IF NOT EXISTS 'BILL_CANCELLED';

-- AlterTable
ALTER TABLE "bills" ADD COLUMN IF NOT EXISTS "cancelled_at" TIMESTAMP(3);
ALTER TABLE "bills" ADD COLUMN IF NOT EXISTS "cancellation_reason" TEXT;
ALTER TABLE "bills" ADD COLUMN IF NOT EXISTS "cancelled_by_user_id" TEXT;
ALTER TABLE "bills" ADD COLUMN IF NOT EXISTS "cancelled_by_name" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "bills_parking_pass_id_idx" ON "bills"("parking_pass_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "bills_organization_id_cancelled_at_idx" ON "bills"("organization_id", "cancelled_at");
