/*
  Warnings:

  - You are about to drop the column `billing_period` on the `rate_plans` table. All the data in the column will be lost.
  - Added the required column `billing_basis` to the `rate_plans` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "ParkingBillingBasis" AS ENUM ('PER_MINUTE', 'PER_HOUR', 'PER_DAY');

-- CreateEnum
CREATE TYPE "ParkingRoundingMode" AS ENUM ('CEIL', 'NEAREST');

-- AlterTable
ALTER TABLE "rate_plans" DROP COLUMN "billing_period",
ADD COLUMN     "billing_basis" "ParkingBillingBasis" NOT NULL,
ADD COLUMN     "increment" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "window_end_minute" INTEGER,
ADD COLUMN     "window_start_minute" INTEGER;

-- DropEnum
DROP TYPE "ParkingBillingPeriod";

-- CreateTable
CREATE TABLE "rate_plan_duration_tiers" (
    "id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "increment_count" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "rate_plan_id" TEXT NOT NULL,

    CONSTRAINT "rate_plan_duration_tiers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_plan_duration_tier_amounts" (
    "id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "duration_tier_id" TEXT NOT NULL,
    "vehicle_type_id" TEXT NOT NULL,

    CONSTRAINT "rate_plan_duration_tier_amounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_plan_overtime_amounts" (
    "id" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "rate_plan_id" TEXT NOT NULL,
    "vehicle_type_id" TEXT NOT NULL,

    CONSTRAINT "rate_plan_overtime_amounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parking_rules" (
    "id" TEXT NOT NULL,
    "grace_minutes" INTEGER NOT NULL DEFAULT 0,
    "rounding_mode" "ParkingRoundingMode" NOT NULL DEFAULT 'CEIL',
    "lost_ticket_fee" DECIMAL(12,2),
    "default_transient_rate_plan_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,

    CONSTRAINT "parking_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parking_terminals" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "property_id" TEXT NOT NULL,

    CONSTRAINT "parking_terminals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "rate_plan_duration_tiers_organization_id_idx" ON "rate_plan_duration_tiers"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "rate_plan_duration_tiers_rate_plan_id_sort_order_key" ON "rate_plan_duration_tiers"("rate_plan_id", "sort_order");

-- CreateIndex
CREATE INDEX "rate_plan_duration_tier_amounts_organization_id_idx" ON "rate_plan_duration_tier_amounts"("organization_id");

-- CreateIndex
CREATE INDEX "rate_plan_duration_tier_amounts_vehicle_type_id_idx" ON "rate_plan_duration_tier_amounts"("vehicle_type_id");

-- CreateIndex
CREATE UNIQUE INDEX "rate_plan_duration_tier_amounts_duration_tier_id_vehicle_ty_key" ON "rate_plan_duration_tier_amounts"("duration_tier_id", "vehicle_type_id");

-- CreateIndex
CREATE INDEX "rate_plan_overtime_amounts_organization_id_idx" ON "rate_plan_overtime_amounts"("organization_id");

-- CreateIndex
CREATE INDEX "rate_plan_overtime_amounts_vehicle_type_id_idx" ON "rate_plan_overtime_amounts"("vehicle_type_id");

-- CreateIndex
CREATE UNIQUE INDEX "rate_plan_overtime_amounts_rate_plan_id_vehicle_type_id_key" ON "rate_plan_overtime_amounts"("rate_plan_id", "vehicle_type_id");

-- CreateIndex
CREATE UNIQUE INDEX "parking_rules_organization_id_key" ON "parking_rules"("organization_id");

-- CreateIndex
CREATE INDEX "parking_rules_default_transient_rate_plan_id_idx" ON "parking_rules"("default_transient_rate_plan_id");

-- CreateIndex
CREATE INDEX "parking_terminals_organization_id_idx" ON "parking_terminals"("organization_id");

-- CreateIndex
CREATE INDEX "parking_terminals_property_id_idx" ON "parking_terminals"("property_id");

-- CreateIndex
CREATE UNIQUE INDEX "parking_terminals_property_id_name_key" ON "parking_terminals"("property_id", "name");

-- AddForeignKey
ALTER TABLE "rate_plan_duration_tiers" ADD CONSTRAINT "rate_plan_duration_tiers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plan_duration_tiers" ADD CONSTRAINT "rate_plan_duration_tiers_rate_plan_id_fkey" FOREIGN KEY ("rate_plan_id") REFERENCES "rate_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plan_duration_tier_amounts" ADD CONSTRAINT "rate_plan_duration_tier_amounts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plan_duration_tier_amounts" ADD CONSTRAINT "rate_plan_duration_tier_amounts_duration_tier_id_fkey" FOREIGN KEY ("duration_tier_id") REFERENCES "rate_plan_duration_tiers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plan_duration_tier_amounts" ADD CONSTRAINT "rate_plan_duration_tier_amounts_vehicle_type_id_fkey" FOREIGN KEY ("vehicle_type_id") REFERENCES "vehicle_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plan_overtime_amounts" ADD CONSTRAINT "rate_plan_overtime_amounts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plan_overtime_amounts" ADD CONSTRAINT "rate_plan_overtime_amounts_rate_plan_id_fkey" FOREIGN KEY ("rate_plan_id") REFERENCES "rate_plans"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rate_plan_overtime_amounts" ADD CONSTRAINT "rate_plan_overtime_amounts_vehicle_type_id_fkey" FOREIGN KEY ("vehicle_type_id") REFERENCES "vehicle_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_rules" ADD CONSTRAINT "parking_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_rules" ADD CONSTRAINT "parking_rules_default_transient_rate_plan_id_fkey" FOREIGN KEY ("default_transient_rate_plan_id") REFERENCES "rate_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_terminals" ADD CONSTRAINT "parking_terminals_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_terminals" ADD CONSTRAINT "parking_terminals_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
