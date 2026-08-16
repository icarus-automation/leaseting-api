-- CreateEnum
CREATE TYPE "SoaSmsStatus" AS ENUM ('NOT_SENT', 'SENT', 'FAILED');

-- CreateEnum
CREATE TYPE "SmsLogStatus" AS ENUM ('PENDING', 'SENT', 'FAILED');

-- AlterTable
ALTER TABLE "bills" ADD COLUMN     "utility_detail" JSONB;

-- CreateTable
CREATE TABLE "soa_statements" (
    "id" TEXT NOT NULL,
    "soa_no" TEXT NOT NULL,
    "statement_date" DATE NOT NULL,
    "total_due" DECIMAL(12,2) NOT NULL,
    "lines" JSONB NOT NULL,
    "file_key" TEXT NOT NULL,
    "sms_status" "SoaSmsStatus" NOT NULL DEFAULT 'NOT_SENT',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organization_id" TEXT NOT NULL,
    "lease_id" TEXT NOT NULL,

    CONSTRAINT "soa_statements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "soa_counters" (
    "organization_id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "soa_counters_pkey" PRIMARY KEY ("organization_id","year")
);

-- CreateTable
CREATE TABLE "sms_logs" (
    "id" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "SmsLogStatus" NOT NULL DEFAULT 'PENDING',
    "provider_message_id" TEXT,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organization_id" TEXT NOT NULL,
    "soa_id" TEXT,

    CONSTRAINT "sms_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "soa_statements_organization_id_idx" ON "soa_statements"("organization_id");

-- CreateIndex
CREATE INDEX "soa_statements_lease_id_idx" ON "soa_statements"("lease_id");

-- CreateIndex
CREATE UNIQUE INDEX "soa_statements_organization_id_soa_no_key" ON "soa_statements"("organization_id", "soa_no");

-- CreateIndex
CREATE INDEX "sms_logs_organization_id_idx" ON "sms_logs"("organization_id");

-- AddForeignKey
ALTER TABLE "soa_statements" ADD CONSTRAINT "soa_statements_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "soa_statements" ADD CONSTRAINT "soa_statements_lease_id_fkey" FOREIGN KEY ("lease_id") REFERENCES "leases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_logs" ADD CONSTRAINT "sms_logs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sms_logs" ADD CONSTRAINT "sms_logs_soa_id_fkey" FOREIGN KEY ("soa_id") REFERENCES "soa_statements"("id") ON DELETE SET NULL ON UPDATE CASCADE;
