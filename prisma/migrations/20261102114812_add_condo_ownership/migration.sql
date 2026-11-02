/*
  Warnings:

  - Added the required column `mode` to the `properties` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "PropertyMode" AS ENUM ('RENTAL', 'CONDO');

-- AlterTable
ALTER TABLE "bills" ADD COLUMN     "ownership_id" TEXT;

-- AlterTable
-- Existing buildings are rentals. The default is dropped so later creates must send a mode.
ALTER TABLE "properties" ADD COLUMN     "mode" "PropertyMode" NOT NULL DEFAULT 'RENTAL';
ALTER TABLE "properties" ALTER COLUMN "mode" DROP DEFAULT;

-- CreateTable
CREATE TABLE "unit_ownerships" (
    "id" TEXT NOT NULL,
    "start_date" DATE NOT NULL,
    "end_date" DATE,
    "price" DECIMAL(12,2),
    "note" TEXT,
    "bills_electricity" BOOLEAN NOT NULL DEFAULT true,
    "bills_water" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "unit_id" TEXT NOT NULL,
    "resident_id" TEXT NOT NULL,

    CONSTRAINT "unit_ownerships_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "unit_ownerships_organization_id_idx" ON "unit_ownerships"("organization_id");

-- CreateIndex
CREATE INDEX "unit_ownerships_unit_id_idx" ON "unit_ownerships"("unit_id");

-- CreateIndex
CREATE INDEX "unit_ownerships_resident_id_idx" ON "unit_ownerships"("resident_id");

-- CreateIndex
CREATE UNIQUE INDEX "unit_ownerships_id_resident_id_key" ON "unit_ownerships"("id", "resident_id");

-- AddForeignKey
ALTER TABLE "unit_ownerships" ADD CONSTRAINT "unit_ownerships_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_ownerships" ADD CONSTRAINT "unit_ownerships_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_ownerships" ADD CONSTRAINT "unit_ownerships_resident_id_fkey" FOREIGN KEY ("resident_id") REFERENCES "residents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_ownership_id_resident_id_fkey" FOREIGN KEY ("ownership_id", "resident_id") REFERENCES "unit_ownerships"("id", "resident_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "unit_ownerships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "unit_ownerships" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "unit_ownerships";
CREATE POLICY "tenant_isolation" ON "unit_ownerships"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- One open ownership per unit. Ended rows stay in the table, so a resale can
-- store the transfer date on the closed end_date and the new start_date.
DROP INDEX IF EXISTS "unit_ownerships_one_current_per_unit";
CREATE UNIQUE INDEX "unit_ownerships_one_current_per_unit"
  ON "unit_ownerships" ("unit_id")
  WHERE "end_date" IS NULL;

-- A bill belongs to a resident plus exactly one billing source, a lease or a
-- unit ownership. Prisma has no CHECK or partial-index concept, so these live here.
ALTER TABLE "bills" DROP CONSTRAINT IF EXISTS "bills_one_billing_source";
ALTER TABLE "bills" ADD CONSTRAINT "bills_one_billing_source" CHECK (
  num_nonnulls("lease_id", "ownership_id") = 1
);

-- One bill per billing source, type, and period. Bills without a period
-- (manual charges, late fees) are not limited here; a late fee is one per rent
-- bill through "source_rent_bill_id". NULLS NOT DISTINCT makes two ownership
-- bills for the same ownership, type, and period collide even though lease_id
-- is null on both. A lease bill and an ownership bill in the same period do not.
DROP INDEX IF EXISTS "bills_one_per_source_type_period";
CREATE UNIQUE INDEX "bills_one_per_source_type_period"
  ON "bills" ("lease_id", "ownership_id", "type", "billing_period") NULLS NOT DISTINCT
  WHERE "billing_period" IS NOT NULL;
