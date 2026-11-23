-- Payment destinations become online-only accounts (bank transfer, e-wallet, or
-- crypto), and a payment's method becomes CASH, CHECK, or ONLINE. An ONLINE
-- payment names the destination it went to. Existing rows are mapped in place.

-- CreateEnum
CREATE TYPE "PaymentDestinationType" AS ENUM ('BANK_TRANSFER', 'E_WALLET', 'CRYPTO');

-- The old pass-payment check compares "method" with an old enum label, so it goes
-- before the method column changes type. Its replacement is added at the end.
ALTER TABLE "parking_pass_payments" DROP CONSTRAINT IF EXISTS "parking_pass_payments_cash_or_destination";

-- AlterTable
ALTER TABLE "parking_pass_payments" ADD COLUMN     "check_bank" TEXT,
ADD COLUMN     "check_date" DATE,
ADD COLUMN     "check_number" TEXT;

-- AlterTable: type and provider_name are filled below before they become required.
ALTER TABLE "payment_destinations" ADD COLUMN     "network" TEXT,
ADD COLUMN     "provider_name" TEXT,
ADD COLUMN     "type" "PaymentDestinationType",
ADD COLUMN     "wallet_address" TEXT,
ALTER COLUMN "account_name" DROP NOT NULL,
ALTER COLUMN "account_number" DROP NOT NULL;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "check_bank" TEXT,
ADD COLUMN     "check_date" DATE,
ADD COLUMN     "check_number" TEXT,
ADD COLUMN     "destination_id" TEXT;

-- These tables are FORCE ROW LEVEL SECURITY, and production migrates as their
-- non-superuser owner with no organization set, so every row is hidden from an
-- UPDATE. Lifting FORCE lets the owner see all rows for the two updates below.
-- It is restored right after, inside the same migration.
ALTER TABLE "payment_destinations" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "payment_submissions" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "payments" NO FORCE ROW LEVEL SECURITY;

-- GCash, and Other (how e-wallets such as Maya were saved), become e-wallets. The
-- rest keep their account name and number as a bank transfer. The provider is
-- the display name, except for GCash.
UPDATE "payment_destinations" SET
  "type" = (CASE "method"::text
    WHEN 'GCASH' THEN 'E_WALLET'
    WHEN 'OTHER' THEN 'E_WALLET'
    ELSE 'BANK_TRANSFER'
  END)::"PaymentDestinationType",
  "provider_name" = CASE "method"::text WHEN 'GCASH' THEN 'GCash' ELSE "display_name" END;

-- A payment approved from a resident submission went to that submission's destination.
UPDATE "payments" SET "destination_id" = "payment_submissions"."destination_id"
FROM "payment_submissions"
WHERE "payments"."submission_id" = "payment_submissions"."id"
  AND "payment_submissions"."destination_id" IS NOT NULL;

ALTER TABLE "payment_destinations" FORCE ROW LEVEL SECURITY;
ALTER TABLE "payment_submissions" FORCE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;

-- AlterTable
ALTER TABLE "payment_destinations" DROP COLUMN "method",
ALTER COLUMN "provider_name" SET NOT NULL,
ALTER COLUMN "type" SET NOT NULL;

-- AlterEnum: Cash and Check stay. A resident submission, and any other old method
-- (bank transfer, GCash, other), was money sent online. A pass payment that named
-- a destination was online too.
BEGIN;
CREATE TYPE "PaymentMethod_new" AS ENUM ('CASH', 'CHECK', 'ONLINE');
ALTER TABLE "payments" ALTER COLUMN "method" TYPE "PaymentMethod_new" USING ((CASE
    WHEN "source" = 'SUBMISSION' THEN 'ONLINE'
    WHEN "method"::text IN ('CASH', 'CHECK') THEN "method"::text
    ELSE 'ONLINE'
  END)::"PaymentMethod_new");
ALTER TABLE "parking_pass_payments" ALTER COLUMN "method" TYPE "PaymentMethod_new" USING ((CASE
    WHEN "destination_id" IS NOT NULL THEN 'ONLINE'
    WHEN "method"::text IN ('CASH', 'CHECK') THEN "method"::text
    ELSE 'ONLINE'
  END)::"PaymentMethod_new");
ALTER TYPE "PaymentMethod" RENAME TO "PaymentMethod_old";
ALTER TYPE "PaymentMethod_new" RENAME TO "PaymentMethod";
DROP TYPE "public"."PaymentMethod_old";
COMMIT;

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
