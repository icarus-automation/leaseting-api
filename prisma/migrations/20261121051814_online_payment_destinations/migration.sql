-- CreateEnum
CREATE TYPE "PaymentDestinationType" AS ENUM ('BANK_TRANSFER', 'E_WALLET', 'CRYPTO');

-- The old pass-payment check compares "method" with an old enum label, so it goes
-- before the method column changes type. Its replacement is added at the end.
ALTER TABLE "parking_pass_payments" DROP CONSTRAINT IF EXISTS "parking_pass_payments_cash_or_destination";

-- AlterTable: payment_destinations stops using PaymentMethod before that enum is replaced.
ALTER TABLE "payment_destinations" DROP COLUMN "method",
ADD COLUMN     "network" TEXT,
ADD COLUMN     "provider_name" TEXT NOT NULL,
ADD COLUMN     "type" "PaymentDestinationType" NOT NULL,
ADD COLUMN     "wallet_address" TEXT,
ALTER COLUMN "account_name" DROP NOT NULL,
ALTER COLUMN "account_number" DROP NOT NULL;

-- AlterEnum
BEGIN;
CREATE TYPE "PaymentMethod_new" AS ENUM ('CASH', 'CHECK', 'ONLINE');
ALTER TABLE "payments" ALTER COLUMN "method" TYPE "PaymentMethod_new" USING ("method"::text::"PaymentMethod_new");
ALTER TABLE "parking_pass_payments" ALTER COLUMN "method" TYPE "PaymentMethod_new" USING ("method"::text::"PaymentMethod_new");
ALTER TYPE "PaymentMethod" RENAME TO "PaymentMethod_old";
ALTER TYPE "PaymentMethod_new" RENAME TO "PaymentMethod";
DROP TYPE "public"."PaymentMethod_old";
COMMIT;

-- AlterTable
ALTER TABLE "parking_pass_payments" ADD COLUMN     "check_bank" TEXT,
ADD COLUMN     "check_date" DATE,
ADD COLUMN     "check_number" TEXT;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "check_bank" TEXT,
ADD COLUMN     "check_date" DATE,
ADD COLUMN     "check_number" TEXT,
ADD COLUMN     "destination_id" TEXT;

-- CreateIndex
CREATE INDEX "payments_destination_id_idx" ON "payments"("destination_id");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_destination_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "payment_destinations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- From prisma/rls/tenant-policies.sql: bank and e-wallet destinations carry an
-- account name and number, crypto a network and wallet address, never both.
ALTER TABLE "payment_destinations" DROP CONSTRAINT IF EXISTS "payment_destinations_type_fields";
ALTER TABLE "payment_destinations" ADD CONSTRAINT "payment_destinations_type_fields" CHECK (
  ("type" = 'CRYPTO'
    AND "network" IS NOT NULL AND "wallet_address" IS NOT NULL
    AND "account_name" IS NULL AND "account_number" IS NULL)
  OR ("type" <> 'CRYPTO'
    AND "account_name" IS NOT NULL AND "account_number" IS NOT NULL
    AND "network" IS NULL AND "wallet_address" IS NULL)
);

-- From prisma/rls/tenant-policies.sql: only an online payment names a destination,
-- and only a check payment carries check details.
ALTER TABLE "payments" DROP CONSTRAINT IF EXISTS "payments_method_details";
ALTER TABLE "payments" ADD CONSTRAINT "payments_method_details" CHECK (
  ("destination_id" IS NULL OR "method" = 'ONLINE')
  AND ("method" = 'CHECK' OR num_nonnulls("check_number", "check_bank", "check_date") = 0)
);

-- From prisma/rls/tenant-policies.sql: as for payments, and an online pass payment
-- names its destination unless the month was paid through its PARKING_PASS bill,
-- whose payment holds the destination.
ALTER TABLE "parking_pass_payments" DROP CONSTRAINT IF EXISTS "parking_pass_payments_method_details";
ALTER TABLE "parking_pass_payments" ADD CONSTRAINT "parking_pass_payments_method_details" CHECK (
  ("destination_id" IS NULL OR "method" = 'ONLINE')
  AND ("method" <> 'ONLINE' OR "destination_id" IS NOT NULL OR "bill_id" IS NOT NULL)
  AND ("method" = 'CHECK' OR num_nonnulls("check_number", "check_bank", "check_date") = 0)
);
