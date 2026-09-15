-- CreateEnum
CREATE TYPE "LateFeeBasis" AS ENUM ('FIXED', 'PERCENT');

-- AlterTable
ALTER TABLE "bills" ADD COLUMN     "charge_name" TEXT,
ADD COLUMN     "source_rent_bill_id" TEXT;

-- CreateTable
CREATE TABLE "late_fee_rules" (
    "id" TEXT NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT false,
    "grace_days" INTEGER NOT NULL DEFAULT 5,
    "basis" "LateFeeBasis" NOT NULL DEFAULT 'FIXED',
    "fixed_amount" DECIMAL(12,2),
    "percent_rate" DECIMAL(5,4),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "charge_item_id" TEXT,

    CONSTRAINT "late_fee_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "late_fee_rules_organization_id_key" ON "late_fee_rules"("organization_id");

-- CreateIndex
CREATE INDEX "late_fee_rules_charge_item_id_idx" ON "late_fee_rules"("charge_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "bills_source_rent_bill_id_key" ON "bills"("source_rent_bill_id");

-- CreateIndex
CREATE INDEX "bills_organization_id_type_status_due_date_idx" ON "bills"("organization_id", "type", "status", "due_date");

-- AddForeignKey
ALTER TABLE "late_fee_rules" ADD CONSTRAINT "late_fee_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "late_fee_rules" ADD CONSTRAINT "late_fee_rules_charge_item_id_fkey" FOREIGN KEY ("charge_item_id") REFERENCES "charge_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_source_rent_bill_id_fkey" FOREIGN KEY ("source_rent_bill_id") REFERENCES "bills"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- RLS for the new tenant-owned table (mirrors prisma/rls/tenant-policies.sql).
ALTER TABLE "late_fee_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "late_fee_rules" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "late_fee_rules";
CREATE POLICY "tenant_isolation" ON "late_fee_rules"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "late_fee_rules" DROP CONSTRAINT IF EXISTS "late_fee_rules_enabled_is_complete";
ALTER TABLE "late_fee_rules" ADD CONSTRAINT "late_fee_rules_enabled_is_complete" CHECK (
  NOT "is_enabled" OR (
    "charge_item_id" IS NOT NULL
    AND (
      ("basis" = 'FIXED' AND "fixed_amount" IS NOT NULL AND "fixed_amount" > 0)
      OR
      ("basis" = 'PERCENT' AND "percent_rate" IS NOT NULL AND "percent_rate" > 0 AND "percent_rate" <= 1)
    )
  )
);
