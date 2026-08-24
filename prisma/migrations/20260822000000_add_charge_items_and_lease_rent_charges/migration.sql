-- Org-managed charge catalogue + the itemised rent breakdown it produces.
--
-- charge_items backs the onboarding wizard's "Lease terms" (rent charges) and
-- "Deposit" steps and the matching Settings page. leases.rent_charges stores
-- the snapshot of the lines that make up monthly_rent — display only; rent
-- generation still reads monthly_rent.

-- CreateTable
CREATE TABLE "charge_items" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "bill_type" "BillType" NOT NULL DEFAULT 'OTHER',
    "default_amount" DECIMAL(12,2),
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,

    CONSTRAINT "charge_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "charge_items_organization_id_idx" ON "charge_items"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "charge_items_organization_id_name_key" ON "charge_items"("organization_id", "name");

-- AddForeignKey
ALTER TABLE "charge_items" ADD CONSTRAINT "charge_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "leases" ADD COLUMN "rent_charges" JSONB;

-- AlterTable: the onboarding wizard now opens on the Overview step.
ALTER TABLE "tenant_onboardings" ALTER COLUMN "current_step_key" SET DEFAULT 'overview';

-- RLS for the new tenant-owned table (mirrors prisma/rls/tenant-policies.sql).
ALTER TABLE "charge_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "charge_items" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "charge_items";
CREATE POLICY "tenant_isolation" ON "charge_items"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
