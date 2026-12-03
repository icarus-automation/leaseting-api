-- CreateEnum
CREATE TYPE "DepositTransactionType" AS ENUM ('HOLD', 'REFUND', 'APPLY_TO_BILL', 'REVERSAL');

-- CreateEnum
CREATE TYPE "LateFeePolicySource" AS ENUM ('ORG_DEFAULT', 'PROPERTY_DEFAULT', 'CUSTOM');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditAction" ADD VALUE 'DEPOSIT_REFUNDED';
ALTER TYPE "AuditAction" ADD VALUE 'DEPOSIT_APPLIED';
ALTER TYPE "AuditAction" ADD VALUE 'LEASE_LATE_FEES_CHANGED';

-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE 'DEPOSIT';

-- AlterTable
ALTER TABLE "bills" ADD COLUMN     "is_deposit" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "charge_items" ADD COLUMN     "is_deposit" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "leases" ADD COLUMN     "auto_late_fees_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "late_fee_basis" "LateFeeBasis",
ADD COLUMN     "late_fee_fixed_amount" DECIMAL(12,2),
ADD COLUMN     "late_fee_grace_days" INTEGER,
ADD COLUMN     "late_fee_percent_rate" DECIMAL(5,4),
ADD COLUMN     "late_fee_policy_at" TIMESTAMP(3),
ADD COLUMN     "late_fee_source" "LateFeePolicySource";

-- AlterTable
ALTER TABLE "properties" ADD COLUMN     "late_fee_basis" "LateFeeBasis",
ADD COLUMN     "late_fee_fixed_amount" DECIMAL(12,2),
ADD COLUMN     "late_fee_grace_days" INTEGER,
ADD COLUMN     "late_fee_percent_rate" DECIMAL(5,4);

-- CreateTable
CREATE TABLE "deposit_ledgers" (
    "id" TEXT NOT NULL,
    "held_balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "lease_id" TEXT NOT NULL,

    CONSTRAINT "deposit_ledgers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deposit_transactions" (
    "id" TEXT NOT NULL,
    "type" "DepositTransactionType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "occurred_on" DATE NOT NULL,
    "note" TEXT,
    "reference_no" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organization_id" TEXT NOT NULL,
    "ledger_id" TEXT NOT NULL,
    "payment_id" TEXT,
    "bill_id" TEXT,
    "reversed_transaction_id" TEXT,
    "created_by_user_id" TEXT,
    "created_by_name" TEXT,

    CONSTRAINT "deposit_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "deposit_ledgers_lease_id_key" ON "deposit_ledgers"("lease_id");

-- CreateIndex
CREATE INDEX "deposit_ledgers_organization_id_idx" ON "deposit_ledgers"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "deposit_transactions_payment_id_key" ON "deposit_transactions"("payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "deposit_transactions_reversed_transaction_id_key" ON "deposit_transactions"("reversed_transaction_id");

-- CreateIndex
CREATE INDEX "deposit_transactions_organization_id_idx" ON "deposit_transactions"("organization_id");

-- CreateIndex
CREATE INDEX "deposit_transactions_ledger_id_occurred_on_idx" ON "deposit_transactions"("ledger_id", "occurred_on");

-- CreateIndex
CREATE INDEX "deposit_transactions_bill_id_idx" ON "deposit_transactions"("bill_id");

-- AddForeignKey
ALTER TABLE "deposit_ledgers" ADD CONSTRAINT "deposit_ledgers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_ledgers" ADD CONSTRAINT "deposit_ledgers_lease_id_fkey" FOREIGN KEY ("lease_id") REFERENCES "leases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_transactions" ADD CONSTRAINT "deposit_transactions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_transactions" ADD CONSTRAINT "deposit_transactions_ledger_id_fkey" FOREIGN KEY ("ledger_id") REFERENCES "deposit_ledgers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_transactions" ADD CONSTRAINT "deposit_transactions_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_transactions" ADD CONSTRAINT "deposit_transactions_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deposit_transactions" ADD CONSTRAINT "deposit_transactions_reversed_transaction_id_fkey" FOREIGN KEY ("reversed_transaction_id") REFERENCES "deposit_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- From prisma/rls/tenant-policies.sql:
-- A deposit bill is a refundable deposit raised under a lease, billed as OTHER. Its
-- payments are held on the lease's deposit ledger, so it never sits on an ownership.
ALTER TABLE "bills" DROP CONSTRAINT IF EXISTS "bills_deposit_is_lease_other";
ALTER TABLE "bills" ADD CONSTRAINT "bills_deposit_is_lease_other" CHECK (
  NOT "is_deposit" OR ("lease_id" IS NOT NULL AND "type" = 'OTHER')
);

-- Only a one-time charge billed as OTHER can be a refundable deposit.
ALTER TABLE "charge_items" DROP CONSTRAINT IF EXISTS "charge_items_deposit_is_one_time_other";
ALTER TABLE "charge_items" ADD CONSTRAINT "charge_items_deposit_is_one_time_other" CHECK (
  NOT "is_deposit" OR ("frequency" = 'ONE_TIME' AND "bill_type" = 'OTHER')
);

-- A property's late-fee override is all there or not there at all.
ALTER TABLE "properties" DROP CONSTRAINT IF EXISTS "properties_late_fee_override_is_complete";
ALTER TABLE "properties" ADD CONSTRAINT "properties_late_fee_override_is_complete" CHECK (
  ("late_fee_basis" IS NULL
    AND "late_fee_grace_days" IS NULL AND "late_fee_fixed_amount" IS NULL AND "late_fee_percent_rate" IS NULL)
  OR ("late_fee_basis" = 'FIXED' AND "late_fee_grace_days" IS NOT NULL AND "late_fee_grace_days" >= 0
    AND "late_fee_fixed_amount" IS NOT NULL AND "late_fee_fixed_amount" > 0 AND "late_fee_percent_rate" IS NULL)
  OR ("late_fee_basis" = 'PERCENT' AND "late_fee_grace_days" IS NOT NULL AND "late_fee_grace_days" >= 0
    AND "late_fee_percent_rate" IS NOT NULL AND "late_fee_percent_rate" > 0 AND "late_fee_percent_rate" <= 1 AND "late_fee_fixed_amount" IS NULL)
);

-- A lease's late-fee snapshot is whole or absent, and automatic late fees are only on
-- while a whole policy is copied onto the lease.
ALTER TABLE "leases" DROP CONSTRAINT IF EXISTS "leases_late_fee_policy_is_complete";
ALTER TABLE "leases" ADD CONSTRAINT "leases_late_fee_policy_is_complete" CHECK (
  ("late_fee_basis" IS NULL AND "late_fee_source" IS NULL AND "late_fee_grace_days" IS NULL
    AND "late_fee_fixed_amount" IS NULL AND "late_fee_percent_rate" IS NULL AND NOT "auto_late_fees_enabled")
  OR ("late_fee_basis" = 'FIXED' AND "late_fee_source" IS NOT NULL AND "late_fee_grace_days" IS NOT NULL AND "late_fee_grace_days" >= 0
    AND "late_fee_fixed_amount" IS NOT NULL AND "late_fee_fixed_amount" > 0 AND "late_fee_percent_rate" IS NULL)
  OR ("late_fee_basis" = 'PERCENT' AND "late_fee_source" IS NOT NULL AND "late_fee_grace_days" IS NOT NULL AND "late_fee_grace_days" >= 0
    AND "late_fee_percent_rate" IS NOT NULL AND "late_fee_percent_rate" > 0 AND "late_fee_percent_rate" <= 1 AND "late_fee_fixed_amount" IS NULL)
);

ALTER TABLE "deposit_ledgers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "deposit_ledgers" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "deposit_ledgers";
CREATE POLICY "tenant_isolation" ON "deposit_ledgers"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- Refunds and applications can never take more than a lease holds.
ALTER TABLE "deposit_ledgers" DROP CONSTRAINT IF EXISTS "deposit_ledgers_held_balance_not_negative";
ALTER TABLE "deposit_ledgers" ADD CONSTRAINT "deposit_ledgers_held_balance_not_negative" CHECK (
  "held_balance" >= 0
);

ALTER TABLE "deposit_transactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "deposit_transactions" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "deposit_transactions";
CREATE POLICY "tenant_isolation" ON "deposit_transactions"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "deposit_transactions" DROP CONSTRAINT IF EXISTS "deposit_transactions_amount_positive";
ALTER TABLE "deposit_transactions" ADD CONSTRAINT "deposit_transactions_amount_positive" CHECK (
  "amount" > 0
);

-- A hold and an application name their payment and bill; a refund names neither; a
-- reversal names only the transaction it undoes.
ALTER TABLE "deposit_transactions" DROP CONSTRAINT IF EXISTS "deposit_transactions_links";
ALTER TABLE "deposit_transactions" ADD CONSTRAINT "deposit_transactions_links" CHECK (
  ("type" IN ('HOLD', 'APPLY_TO_BILL')
    AND "payment_id" IS NOT NULL AND "bill_id" IS NOT NULL AND "reversed_transaction_id" IS NULL)
  OR ("type" = 'REFUND'
    AND "payment_id" IS NULL AND "bill_id" IS NULL AND "reversed_transaction_id" IS NULL)
  OR ("type" = 'REVERSAL'
    AND "payment_id" IS NULL AND "bill_id" IS NULL AND "reversed_transaction_id" IS NOT NULL)
);

-- The deposit ledger is append-only for every role the app connects as: a mistake is
-- undone by a REVERSAL row, never by editing or deleting one.
CREATE OR REPLACE FUNCTION "deposit_transactions_reject_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'deposit_transactions is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

DROP TRIGGER IF EXISTS "deposit_transactions_append_only" ON "deposit_transactions";
CREATE TRIGGER "deposit_transactions_append_only"
  BEFORE UPDATE OR DELETE ON "deposit_transactions"
  FOR EACH ROW EXECUTE FUNCTION "deposit_transactions_reject_change"();

DROP TRIGGER IF EXISTS "deposit_transactions_no_truncate" ON "deposit_transactions";
CREATE TRIGGER "deposit_transactions_no_truncate"
  BEFORE TRUNCATE ON "deposit_transactions"
  FOR EACH STATEMENT EXECUTE FUNCTION "deposit_transactions_reject_change"();
