-- AlterEnum
ALTER TYPE "BillType" ADD VALUE 'PARKING_PASS';

-- AlterTable
ALTER TABLE "bills" ADD COLUMN     "parking_pass_id" TEXT;

-- AlterTable
ALTER TABLE "parking_pass_payments" ADD COLUMN     "bill_id" TEXT;

-- AlterTable
ALTER TABLE "parking_passes" ADD COLUMN     "auto_renew" BOOLEAN NOT NULL DEFAULT true;

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_parking_pass_id_fkey" FOREIGN KEY ("parking_pass_id") REFERENCES "parking_passes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_payments" ADD CONSTRAINT "parking_pass_payments_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateIndex
CREATE UNIQUE INDEX "bills_parking_pass_id_billing_period_key" ON "bills"("parking_pass_id", "billing_period");

-- CreateIndex
CREATE UNIQUE INDEX "parking_pass_payments_bill_id_key" ON "parking_pass_payments"("bill_id");


-- From prisma/rls/tenant-policies.sql: parking pass bills leave the
-- one-per-source-type-period guard, so two passes on one lease can each bill
-- their own month. "bills_parking_pass_id_billing_period_key" keeps one per pass.
DROP INDEX IF EXISTS "bills_one_per_source_type_period";
CREATE UNIQUE INDEX "bills_one_per_source_type_period"
  ON "bills" ("lease_id", "ownership_id", "type", "billing_period") NULLS NOT DISTINCT
  WHERE "billing_period" IS NOT NULL AND "parking_pass_id" IS NULL;

-- From prisma/rls/tenant-policies.sql: a month paid through its bill carries the
-- bill payment's method, and a staff-recorded bill payment names no destination.
ALTER TABLE "parking_pass_payments" DROP CONSTRAINT IF EXISTS "parking_pass_payments_cash_or_destination";
ALTER TABLE "parking_pass_payments" ADD CONSTRAINT "parking_pass_payments_cash_or_destination" CHECK (
  ("destination_id" IS NULL AND "method" = 'CASH')
  OR "destination_id" IS NOT NULL
  OR "bill_id" IS NOT NULL
);
