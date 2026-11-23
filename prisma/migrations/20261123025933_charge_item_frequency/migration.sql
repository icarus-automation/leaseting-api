-- CreateEnum
CREATE TYPE "ChargeFrequency" AS ENUM ('MONTHLY', 'ONE_TIME');

-- CreateEnum
CREATE TYPE "ChargeItemSystemKey" AS ENUM ('LATE_FEE', 'SECURITY_DEPOSIT');

-- AlterTable
ALTER TABLE "charge_items" ADD COLUMN     "frequency" "ChargeFrequency" NOT NULL DEFAULT 'MONTHLY',
ADD COLUMN     "system_key" "ChargeItemSystemKey";

-- CreateIndex
CREATE UNIQUE INDEX "charge_items_organization_id_system_key_key" ON "charge_items"("organization_id", "system_key");
