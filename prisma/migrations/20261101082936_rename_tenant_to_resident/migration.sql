-- CreateEnum
CREATE TYPE "ResidentAccountStatus" AS ENUM ('ACTIVE', 'DISABLED');

-- DropForeignKey
ALTER TABLE "leases" DROP CONSTRAINT "leases_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "maintenance_requests" DROP CONSTRAINT "maintenance_requests_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "payment_submissions" DROP CONSTRAINT "payment_submissions_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "tenant_accounts" DROP CONSTRAINT "tenant_accounts_organization_id_fkey";

-- DropForeignKey
ALTER TABLE "tenant_accounts" DROP CONSTRAINT "tenant_accounts_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "tenant_accounts" DROP CONSTRAINT "tenant_accounts_user_id_fkey";

-- DropForeignKey
ALTER TABLE "tenant_documents" DROP CONSTRAINT "tenant_documents_organization_id_fkey";

-- DropForeignKey
ALTER TABLE "tenant_documents" DROP CONSTRAINT "tenant_documents_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "tenant_onboardings" DROP CONSTRAINT "tenant_onboardings_lease_id_fkey";

-- DropForeignKey
ALTER TABLE "tenant_onboardings" DROP CONSTRAINT "tenant_onboardings_organization_id_fkey";

-- DropForeignKey
ALTER TABLE "tenant_onboardings" DROP CONSTRAINT "tenant_onboardings_tenant_id_fkey";

-- DropForeignKey
ALTER TABLE "tenant_onboardings" DROP CONSTRAINT "tenant_onboardings_unit_id_fkey";

-- DropForeignKey
ALTER TABLE "tenants" DROP CONSTRAINT "tenants_organization_id_fkey";

-- DropIndex
DROP INDEX "leases_tenant_id_idx";

-- DropIndex
DROP INDEX "maintenance_requests_tenant_id_created_at_idx";

-- DropIndex
DROP INDEX "maintenance_requests_tenant_id_idempotency_key_key";

-- DropIndex
DROP INDEX "payment_submissions_tenant_id_created_at_idx";

-- DropIndex
DROP INDEX "payment_submissions_tenant_id_idempotency_key_key";

-- AlterTable
ALTER TABLE "leases" DROP COLUMN "tenant_id",
ADD COLUMN     "resident_id" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "maintenance_requests" DROP COLUMN "tenant_id",
ADD COLUMN     "resident_id" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "payment_submissions" DROP COLUMN "tenant_id",
DROP COLUMN "tenant_note",
ADD COLUMN     "resident_id" TEXT NOT NULL,
ADD COLUMN     "resident_note" TEXT;

-- DropTable
DROP TABLE "tenant_accounts";

-- DropTable
DROP TABLE "tenant_documents";

-- DropTable
DROP TABLE "tenant_onboardings";

-- DropTable
DROP TABLE "tenants";

-- DropEnum
DROP TYPE "TenantAccountStatus";

-- CreateTable
CREATE TABLE "residents" (
    "id" TEXT NOT NULL,
    "first_name" TEXT NOT NULL,
    "last_name" TEXT NOT NULL,
    "email" TEXT,
    "contact_no" TEXT NOT NULL,
    "photo_key" TEXT,
    "notes" TEXT,
    "is_archived" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,

    CONSTRAINT "residents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resident_documents" (
    "id" TEXT NOT NULL,
    "file_key" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "label" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organization_id" TEXT NOT NULL,
    "resident_id" TEXT NOT NULL,

    CONSTRAINT "resident_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resident_accounts" (
    "id" TEXT NOT NULL,
    "status" "ResidentAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "must_change_password" BOOLEAN NOT NULL DEFAULT true,
    "activated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "disabled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "resident_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,

    CONSTRAINT "resident_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resident_onboardings" (
    "id" TEXT NOT NULL,
    "status" "OnboardingStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "current_step_key" TEXT NOT NULL DEFAULT 'overview',
    "steps_state" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "resident_id" TEXT,
    "unit_id" TEXT,
    "lease_id" TEXT,

    CONSTRAINT "resident_onboardings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "residents_organization_id_idx" ON "residents"("organization_id");

-- CreateIndex
CREATE INDEX "resident_documents_organization_id_idx" ON "resident_documents"("organization_id");

-- CreateIndex
CREATE INDEX "resident_documents_resident_id_idx" ON "resident_documents"("resident_id");

-- CreateIndex
CREATE UNIQUE INDEX "resident_accounts_resident_id_key" ON "resident_accounts"("resident_id");

-- CreateIndex
CREATE UNIQUE INDEX "resident_accounts_user_id_key" ON "resident_accounts"("user_id");

-- CreateIndex
CREATE INDEX "resident_accounts_organization_id_idx" ON "resident_accounts"("organization_id");

-- CreateIndex
CREATE INDEX "resident_onboardings_organization_id_status_idx" ON "resident_onboardings"("organization_id", "status");

-- CreateIndex
CREATE INDEX "leases_resident_id_idx" ON "leases"("resident_id");

-- CreateIndex
CREATE INDEX "maintenance_requests_resident_id_created_at_idx" ON "maintenance_requests"("resident_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_requests_resident_id_idempotency_key_key" ON "maintenance_requests"("resident_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "payment_submissions_resident_id_created_at_idx" ON "payment_submissions"("resident_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payment_submissions_resident_id_idempotency_key_key" ON "payment_submissions"("resident_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "residents" ADD CONSTRAINT "residents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resident_documents" ADD CONSTRAINT "resident_documents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resident_documents" ADD CONSTRAINT "resident_documents_resident_id_fkey" FOREIGN KEY ("resident_id") REFERENCES "residents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leases" ADD CONSTRAINT "leases_resident_id_fkey" FOREIGN KEY ("resident_id") REFERENCES "residents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resident_accounts" ADD CONSTRAINT "resident_accounts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resident_accounts" ADD CONSTRAINT "resident_accounts_resident_id_fkey" FOREIGN KEY ("resident_id") REFERENCES "residents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resident_accounts" ADD CONSTRAINT "resident_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_resident_id_fkey" FOREIGN KEY ("resident_id") REFERENCES "residents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_resident_id_fkey" FOREIGN KEY ("resident_id") REFERENCES "residents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resident_onboardings" ADD CONSTRAINT "resident_onboardings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resident_onboardings" ADD CONSTRAINT "resident_onboardings_resident_id_fkey" FOREIGN KEY ("resident_id") REFERENCES "residents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resident_onboardings" ADD CONSTRAINT "resident_onboardings_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resident_onboardings" ADD CONSTRAINT "resident_onboardings_lease_id_fkey" FOREIGN KEY ("lease_id") REFERENCES "leases"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- RLS for the renamed tables. Prisma cannot express policies, so these blocks
-- are copied from prisma/rls/tenant-policies.sql. Dropping the old tables
-- drops the policies that were created for them.
ALTER TABLE "residents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "residents" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "residents";
CREATE POLICY "tenant_isolation" ON "residents"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
ALTER TABLE "resident_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "resident_documents" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "resident_documents";
CREATE POLICY "tenant_isolation" ON "resident_documents"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
ALTER TABLE "resident_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "resident_accounts" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "resident_accounts";
CREATE POLICY "tenant_isolation" ON "resident_accounts"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
ALTER TABLE "resident_onboardings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "resident_onboardings" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "resident_onboardings";
CREATE POLICY "tenant_isolation" ON "resident_onboardings"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
