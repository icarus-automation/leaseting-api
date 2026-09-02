-- CreateEnum
CREATE TYPE "ParkingBillingPeriod" AS ENUM ('HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY');

-- CreateTable
CREATE TABLE "vehicle_types" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,

    CONSTRAINT "vehicle_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_plans" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "billing_period" "ParkingBillingPeriod" NOT NULL,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,

    CONSTRAINT "rate_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_plan_amounts" (
    "id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "rate_plan_id" TEXT NOT NULL,
    "vehicle_type_id" TEXT NOT NULL,

    CONSTRAINT "rate_plan_amounts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vehicle_types_organization_id_idx" ON "vehicle_types"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_types_organization_id_name_key" ON "vehicle_types"("organization_id", "name");

-- CreateIndex
CREATE INDEX "rate_plans_organization_id_idx" ON "rate_plans"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "rate_plans_organization_id_name_key" ON "rate_plans"("organization_id", "name");

-- CreateIndex
CREATE INDEX "rate_plan_amounts_organization_id_idx" ON "rate_plan_amounts"("organization_id");

-- CreateIndex
CREATE INDEX "rate_plan_amounts_vehicle_type_id_idx" ON "rate_plan_amounts"("vehicle_type_id");

-- CreateIndex
CREATE UNIQUE INDEX "rate_plan_amounts_rate_plan_id_vehicle_type_id_key" ON "rate_plan_amounts"("rate_plan_id", "vehicle_type_id");

-- AddForeignKey
ALTER TABLE "vehicle_types" ADD CONSTRAINT "vehicle_types_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plans" ADD CONSTRAINT "rate_plans_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plan_amounts" ADD CONSTRAINT "rate_plan_amounts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plan_amounts" ADD CONSTRAINT "rate_plan_amounts_rate_plan_id_fkey" FOREIGN KEY ("rate_plan_id") REFERENCES "rate_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plan_amounts" ADD CONSTRAINT "rate_plan_amounts_vehicle_type_id_fkey" FOREIGN KEY ("vehicle_type_id") REFERENCES "vehicle_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS for the new tenant-owned tables (mirrors prisma/rls/tenant-policies.sql).
ALTER TABLE "vehicle_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vehicle_types" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "vehicle_types";
CREATE POLICY "tenant_isolation" ON "vehicle_types"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "rate_plans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_plans" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "rate_plans";
CREATE POLICY "tenant_isolation" ON "rate_plans"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "rate_plan_amounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_plan_amounts" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "rate_plan_amounts";
CREATE POLICY "tenant_isolation" ON "rate_plan_amounts"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
