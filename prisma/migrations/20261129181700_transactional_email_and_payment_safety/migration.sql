/*
  Warnings:

  - You are about to drop the column `must_change_password` on the `resident_accounts` table. All the data in the column will be lost.
  - Added the required column `acknowledgement_no` to the `payments` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "contact_email" TEXT;

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "acknowledgement_no" TEXT NOT NULL,
ADD COLUMN     "idempotency_key" TEXT;

-- AlterTable
ALTER TABLE "resident_accounts" DROP COLUMN "must_change_password";

-- CreateTable
CREATE TABLE "acknowledgement_counters" (
    "organization_id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "acknowledgement_counters_pkey" PRIMARY KEY ("organization_id","year")
);

-- CreateIndex
CREATE UNIQUE INDEX "payments_organization_id_acknowledgement_no_key" ON "payments"("organization_id", "acknowledgement_no");

-- CreateIndex
CREATE UNIQUE INDEX "payments_organization_id_idempotency_key_key" ON "payments"("organization_id", "idempotency_key");

ALTER TABLE "acknowledgement_counters" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "acknowledgement_counters" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "acknowledgement_counters";
CREATE POLICY "tenant_isolation" ON "acknowledgement_counters"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
