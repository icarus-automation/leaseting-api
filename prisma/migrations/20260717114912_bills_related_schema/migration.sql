/*
  Warnings:

  - A unique constraint covering the columns `[lease_id,type,billing_period]` on the table `bills` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "bills" ADD COLUMN     "billing_period" DATE;

-- AlterTable
ALTER TABLE "sms_logs" ADD COLUMN     "bill_id" TEXT,
ADD COLUMN     "reminder_stage" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "bills_lease_id_type_billing_period_key" ON "bills"("lease_id", "type", "billing_period");

-- CreateIndex
CREATE INDEX "sms_logs_bill_id_reminder_stage_idx" ON "sms_logs"("bill_id", "reminder_stage");

-- AddForeignKey
ALTER TABLE "sms_logs" ADD CONSTRAINT "sms_logs_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE SET NULL ON UPDATE CASCADE;
