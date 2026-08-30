-- CreateEnum
CREATE TYPE "TenantAccountStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "PaymentSubmissionStatus" AS ENUM ('PENDING_REVIEW', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PaymentSource" AS ENUM ('STAFF', 'SUBMISSION', 'ONBOARDING', 'LEGACY');

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "created_by_user_id" TEXT,
ADD COLUMN     "source" "PaymentSource" NOT NULL DEFAULT 'LEGACY',
ADD COLUMN     "submission_id" TEXT,
ADD COLUMN     "void_reason" TEXT,
ADD COLUMN     "voided_at" TIMESTAMP(3),
ADD COLUMN     "voided_by_user_id" TEXT;

-- CreateTable
CREATE TABLE "tenant_accounts" (
    "id" TEXT NOT NULL,
    "status" "TenantAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "must_change_password" BOOLEAN NOT NULL DEFAULT true,
    "activated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disabled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,

    CONSTRAINT "tenant_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_destinations" (
    "id" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "account_name" TEXT NOT NULL,
    "account_number" TEXT NOT NULL,
    "qr_image_key" TEXT NOT NULL,
    "instructions" TEXT,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "property_id" TEXT,

    CONSTRAINT "payment_destinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_submissions" (
    "id" TEXT NOT NULL,
    "status" "PaymentSubmissionStatus" NOT NULL DEFAULT 'PENDING_REVIEW',
    "amount" DECIMAL(12,2) NOT NULL,
    "paid_on" DATE NOT NULL,
    "reference_no" TEXT,
    "tenant_note" TEXT,
    "proof_key" TEXT NOT NULL,
    "proof_mime" TEXT NOT NULL,
    "proof_bytes" INTEGER NOT NULL,
    "destination_name" TEXT NOT NULL,
    "account_name" TEXT NOT NULL,
    "account_number" TEXT NOT NULL,
    "rejection_reason" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "lease_id" TEXT NOT NULL,
    "bill_id" TEXT NOT NULL,
    "destination_id" TEXT,
    "reviewed_by_user_id" TEXT,

    CONSTRAINT "payment_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_accounts_tenant_id_key" ON "tenant_accounts"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_accounts_user_id_key" ON "tenant_accounts"("user_id");

-- CreateIndex
CREATE INDEX "tenant_accounts_organization_id_idx" ON "tenant_accounts"("organization_id");

-- CreateIndex
CREATE INDEX "payment_destinations_organization_id_is_enabled_display_ord_idx" ON "payment_destinations"("organization_id", "is_enabled", "display_order");

-- CreateIndex
CREATE INDEX "payment_destinations_property_id_idx" ON "payment_destinations"("property_id");

-- CreateIndex
CREATE INDEX "payment_submissions_organization_id_status_idx" ON "payment_submissions"("organization_id", "status");

-- CreateIndex
CREATE INDEX "payment_submissions_bill_id_status_idx" ON "payment_submissions"("bill_id", "status");

-- CreateIndex
CREATE INDEX "payment_submissions_tenant_id_created_at_idx" ON "payment_submissions"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payment_submissions_tenant_id_idempotency_key_key" ON "payment_submissions"("tenant_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "payments_submission_id_key" ON "payments"("submission_id");

-- CreateIndex
CREATE INDEX "payments_created_by_user_id_idx" ON "payments"("created_by_user_id");

-- CreateIndex
CREATE INDEX "payments_voided_by_user_id_idx" ON "payments"("voided_by_user_id");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_voided_by_user_id_fkey" FOREIGN KEY ("voided_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "payment_submissions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_accounts" ADD CONSTRAINT "tenant_accounts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_accounts" ADD CONSTRAINT "tenant_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_accounts" ADD CONSTRAINT "tenant_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_destinations" ADD CONSTRAINT "payment_destinations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_destinations" ADD CONSTRAINT "payment_destinations_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_lease_id_fkey" FOREIGN KEY ("lease_id") REFERENCES "leases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_destination_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "payment_destinations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_reviewed_by_user_id_fkey" FOREIGN KEY ("reviewed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- RLS for new tenant-owned tables (source of truth: prisma/rls/tenant-policies.sql).
ALTER TABLE "tenant_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_accounts" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "tenant_accounts";
CREATE POLICY "tenant_isolation" ON "tenant_accounts"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "payment_destinations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_destinations" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "payment_destinations";
CREATE POLICY "tenant_isolation" ON "payment_destinations"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "payment_submissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_submissions" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "payment_submissions";
CREATE POLICY "tenant_isolation" ON "payment_submissions"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- One pending claim per bill, enforced at write time (not only a pre-check).
DROP INDEX IF EXISTS "payment_submissions_one_pending_per_bill";
CREATE UNIQUE INDEX "payment_submissions_one_pending_per_bill"
  ON "payment_submissions" ("bill_id")
  WHERE "status" = 'PENDING_REVIEW';

