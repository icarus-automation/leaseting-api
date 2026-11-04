-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditAction" ADD VALUE 'PARKING_PASS_PLATE_CHANGED';
ALTER TYPE "AuditAction" ADD VALUE 'PARKING_PASS_ENDED';
ALTER TYPE "AuditAction" ADD VALUE 'PARKING_PASS_REFUNDED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditTargetType" ADD VALUE 'PARKING_PASS';
ALTER TYPE "AuditTargetType" ADD VALUE 'PARKING_PASS_PAYMENT';

-- CreateTable
CREATE TABLE "parking_pass_settings" (
    "id" TEXT NOT NULL,
    "grace_days" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "property_id" TEXT NOT NULL,

    CONSTRAINT "parking_pass_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parking_pass_prices" (
    "id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "property_id" TEXT NOT NULL,
    "vehicle_type_id" TEXT NOT NULL,

    CONSTRAINT "parking_pass_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parking_passes" (
    "id" TEXT NOT NULL,
    "plate_display" TEXT NOT NULL,
    "plate_key" TEXT NOT NULL,
    "holder_name" TEXT NOT NULL,
    "holder_contact" TEXT,
    "paid_until" DATE NOT NULL,
    "ended_at" TIMESTAMP(3),
    "end_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "property_id" TEXT NOT NULL,
    "vehicle_type_id" TEXT NOT NULL,
    "lease_id" TEXT,
    "ownership_id" TEXT,
    "ended_by_id" TEXT,

    CONSTRAINT "parking_passes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parking_pass_payments" (
    "id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "period_start" DATE NOT NULL,
    "period_end" DATE NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "destination_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organization_id" TEXT NOT NULL,
    "pass_id" TEXT NOT NULL,
    "destination_id" TEXT,
    "taken_by_id" TEXT NOT NULL,
    "shift_id" TEXT,

    CONSTRAINT "parking_pass_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parking_pass_refunds" (
    "id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organization_id" TEXT NOT NULL,
    "payment_id" TEXT NOT NULL,
    "refunded_by_id" TEXT NOT NULL,

    CONSTRAINT "parking_pass_refunds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "parking_pass_settings_property_id_key" ON "parking_pass_settings"("property_id");

-- CreateIndex
CREATE INDEX "parking_pass_settings_organization_id_idx" ON "parking_pass_settings"("organization_id");

-- CreateIndex
CREATE INDEX "parking_pass_prices_organization_id_idx" ON "parking_pass_prices"("organization_id");

-- CreateIndex
CREATE INDEX "parking_pass_prices_vehicle_type_id_idx" ON "parking_pass_prices"("vehicle_type_id");

-- CreateIndex
CREATE UNIQUE INDEX "parking_pass_prices_property_id_vehicle_type_id_key" ON "parking_pass_prices"("property_id", "vehicle_type_id");

-- CreateIndex
CREATE INDEX "parking_passes_organization_id_idx" ON "parking_passes"("organization_id");

-- CreateIndex
CREATE INDEX "parking_passes_property_id_plate_key_idx" ON "parking_passes"("property_id", "plate_key");

-- CreateIndex
CREATE INDEX "parking_passes_vehicle_type_id_idx" ON "parking_passes"("vehicle_type_id");

-- CreateIndex
CREATE INDEX "parking_passes_lease_id_idx" ON "parking_passes"("lease_id");

-- CreateIndex
CREATE INDEX "parking_passes_ownership_id_idx" ON "parking_passes"("ownership_id");

-- CreateIndex
CREATE INDEX "parking_passes_ended_by_id_idx" ON "parking_passes"("ended_by_id");

-- CreateIndex
CREATE INDEX "parking_pass_payments_organization_id_idx" ON "parking_pass_payments"("organization_id");

-- CreateIndex
CREATE INDEX "parking_pass_payments_pass_id_idx" ON "parking_pass_payments"("pass_id");

-- CreateIndex
CREATE INDEX "parking_pass_payments_destination_id_idx" ON "parking_pass_payments"("destination_id");

-- CreateIndex
CREATE INDEX "parking_pass_payments_taken_by_id_idx" ON "parking_pass_payments"("taken_by_id");

-- CreateIndex
CREATE INDEX "parking_pass_payments_shift_id_idx" ON "parking_pass_payments"("shift_id");

-- CreateIndex
CREATE INDEX "parking_pass_refunds_organization_id_idx" ON "parking_pass_refunds"("organization_id");

-- CreateIndex
CREATE INDEX "parking_pass_refunds_payment_id_idx" ON "parking_pass_refunds"("payment_id");

-- CreateIndex
CREATE INDEX "parking_pass_refunds_refunded_by_id_idx" ON "parking_pass_refunds"("refunded_by_id");

-- AddForeignKey
ALTER TABLE "parking_pass_settings" ADD CONSTRAINT "parking_pass_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_settings" ADD CONSTRAINT "parking_pass_settings_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_prices" ADD CONSTRAINT "parking_pass_prices_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_prices" ADD CONSTRAINT "parking_pass_prices_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_prices" ADD CONSTRAINT "parking_pass_prices_vehicle_type_id_fkey" FOREIGN KEY ("vehicle_type_id") REFERENCES "vehicle_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_passes" ADD CONSTRAINT "parking_passes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_passes" ADD CONSTRAINT "parking_passes_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_passes" ADD CONSTRAINT "parking_passes_vehicle_type_id_fkey" FOREIGN KEY ("vehicle_type_id") REFERENCES "vehicle_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_passes" ADD CONSTRAINT "parking_passes_lease_id_fkey" FOREIGN KEY ("lease_id") REFERENCES "leases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_passes" ADD CONSTRAINT "parking_passes_ownership_id_fkey" FOREIGN KEY ("ownership_id") REFERENCES "unit_ownerships"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_passes" ADD CONSTRAINT "parking_passes_ended_by_id_fkey" FOREIGN KEY ("ended_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_payments" ADD CONSTRAINT "parking_pass_payments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_payments" ADD CONSTRAINT "parking_pass_payments_pass_id_fkey" FOREIGN KEY ("pass_id") REFERENCES "parking_passes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_payments" ADD CONSTRAINT "parking_pass_payments_destination_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "payment_destinations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_payments" ADD CONSTRAINT "parking_pass_payments_taken_by_id_fkey" FOREIGN KEY ("taken_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_payments" ADD CONSTRAINT "parking_pass_payments_shift_id_fkey" FOREIGN KEY ("shift_id") REFERENCES "parking_shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_refunds" ADD CONSTRAINT "parking_pass_refunds_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_refunds" ADD CONSTRAINT "parking_pass_refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "parking_pass_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_pass_refunds" ADD CONSTRAINT "parking_pass_refunds_refunded_by_id_fkey" FOREIGN KEY ("refunded_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS, checks, and the one-open-pass index (mirrors prisma/rls/tenant-policies.sql).

ALTER TABLE "parking_pass_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_pass_settings" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_pass_settings";
CREATE POLICY "tenant_isolation" ON "parking_pass_settings"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "parking_pass_settings" DROP CONSTRAINT IF EXISTS "parking_pass_settings_grace_days_nonnegative";
ALTER TABLE "parking_pass_settings" ADD CONSTRAINT "parking_pass_settings_grace_days_nonnegative" CHECK (
  "grace_days" >= 0
);

ALTER TABLE "parking_pass_prices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_pass_prices" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_pass_prices";
CREATE POLICY "tenant_isolation" ON "parking_pass_prices"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "parking_pass_prices" DROP CONSTRAINT IF EXISTS "parking_pass_prices_amount_positive";
ALTER TABLE "parking_pass_prices" ADD CONSTRAINT "parking_pass_prices_amount_positive" CHECK (
  "amount" > 0
);

ALTER TABLE "parking_passes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_passes" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_passes";
CREATE POLICY "tenant_isolation" ON "parking_passes"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- A pass may name a lease, an ownership, or neither. Never both.
ALTER TABLE "parking_passes" DROP CONSTRAINT IF EXISTS "parking_passes_one_holder_link";
ALTER TABLE "parking_passes" ADD CONSTRAINT "parking_passes_one_holder_link" CHECK (
  num_nonnulls("lease_id", "ownership_id") <= 1
);

-- Prisma has no partial-index concept. Ended passes keep the plate for history.
CREATE UNIQUE INDEX IF NOT EXISTS "parking_passes_one_open_per_plate"
  ON "parking_passes" ("property_id", "plate_key")
  WHERE "ended_at" IS NULL;

ALTER TABLE "parking_pass_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_pass_payments" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_pass_payments";
CREATE POLICY "tenant_isolation" ON "parking_pass_payments"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- Cash has no destination. Any other collection names the destination it used.
ALTER TABLE "parking_pass_payments" DROP CONSTRAINT IF EXISTS "parking_pass_payments_cash_or_destination";
ALTER TABLE "parking_pass_payments" ADD CONSTRAINT "parking_pass_payments_cash_or_destination" CHECK (
  ("destination_id" IS NULL AND "method" = 'CASH')
  OR "destination_id" IS NOT NULL
);

ALTER TABLE "parking_pass_payments" DROP CONSTRAINT IF EXISTS "parking_pass_payments_amount_positive";
ALTER TABLE "parking_pass_payments" ADD CONSTRAINT "parking_pass_payments_amount_positive" CHECK (
  "amount" > 0
);

ALTER TABLE "parking_pass_refunds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_pass_refunds" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_pass_refunds";
CREATE POLICY "tenant_isolation" ON "parking_pass_refunds"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "parking_pass_refunds" DROP CONSTRAINT IF EXISTS "parking_pass_refunds_amount_positive";
ALTER TABLE "parking_pass_refunds" ADD CONSTRAINT "parking_pass_refunds_amount_positive" CHECK (
  "amount" > 0
);
