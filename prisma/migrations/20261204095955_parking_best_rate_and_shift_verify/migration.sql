-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditAction" ADD VALUE 'PARKING_RATE_OVERRIDDEN';
ALTER TYPE "AuditAction" ADD VALUE 'PARKING_SHIFT_VERIFIED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditTargetType" ADD VALUE 'PARKING_SESSION';
ALTER TYPE "AuditTargetType" ADD VALUE 'PARKING_SHIFT';

-- AlterTable
ALTER TABLE "parking_sessions" ADD COLUMN     "payment_destination_id" TEXT,
ADD COLUMN     "payment_destination_name" TEXT,
ADD COLUMN     "payment_method" "PaymentMethod" NOT NULL DEFAULT 'CASH',
ADD COLUMN     "payment_reference" TEXT,
ADD COLUMN     "payment_reference_last4" TEXT,
ADD COLUMN     "rate_plan_overridden" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "parking_shifts" ADD COLUMN     "received_cash" DECIMAL(12,2),
ADD COLUMN     "verify_note" TEXT;

-- CreateIndex
CREATE INDEX "parking_sessions_payment_destination_id_idx" ON "parking_sessions"("payment_destination_id");

-- AddForeignKey
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_payment_destination_id_fkey" FOREIGN KEY ("payment_destination_id") REFERENCES "payment_destinations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- From prisma/rls/tenant-policies.sql. Every existing exit is cash with no destination or
-- reference (the column defaults), and no existing shift has a received amount, so both
-- constraints hold on live rows as they are.
ALTER TABLE "parking_sessions" DROP CONSTRAINT IF EXISTS "parking_sessions_payment_details";
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_payment_details" CHECK (
  (
    "payment_method" = 'CASH'
    AND num_nonnulls("payment_destination_id", "payment_destination_name", "payment_reference_last4", "payment_reference") = 0
  )
  OR (
    "payment_method" = 'ONLINE'
    AND "payment_destination_id" IS NOT NULL
    AND "payment_destination_name" IS NOT NULL
    AND "payment_reference_last4" ~ '^[A-Z0-9]{4}$'
  )
);

ALTER TABLE "parking_shifts" DROP CONSTRAINT IF EXISTS "parking_shifts_received_when_verified";
ALTER TABLE "parking_shifts" ADD CONSTRAINT "parking_shifts_received_when_verified" CHECK (
  ("received_cash" IS NULL OR ("status" = 'CONFIRMED' AND "received_cash" >= 0))
  AND ("verify_note" IS NULL OR "received_cash" IS NOT NULL)
);
