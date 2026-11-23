-- CreateEnum
CREATE TYPE "PrivacyConsentSource" AS ENUM ('STAFF_ATTESTED', 'TENANT_APP');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditAction" ADD VALUE 'RESIDENT_RESTORED';
ALTER TYPE "AuditAction" ADD VALUE 'PRIVACY_NOTICE_PUBLISHED';
ALTER TYPE "AuditAction" ADD VALUE 'PRIVACY_CONSENT_RECORDED';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditTargetType" ADD VALUE 'PRIVACY_NOTICE';
ALTER TYPE "AuditTargetType" ADD VALUE 'PRIVACY_CONSENT';

-- CreateTable
CREATE TABLE "privacy_notice_versions" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "is_starter" BOOLEAN NOT NULL DEFAULT false,
    "published_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_by_id" TEXT,
    "published_by_name" TEXT,
    "published_by_email" TEXT,
    "organization_id" TEXT NOT NULL,

    CONSTRAINT "privacy_notice_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "privacy_consents" (
    "id" TEXT NOT NULL,
    "source" "PrivacyConsentSource" NOT NULL,
    "recorded_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recorded_by_id" TEXT,
    "recorded_by_name" TEXT,
    "recorded_by_email" TEXT,
    "onboarding_id" TEXT,
    "organization_id" TEXT NOT NULL,
    "resident_id" TEXT NOT NULL,
    "notice_version_id" TEXT NOT NULL,

    CONSTRAINT "privacy_consents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "privacy_notice_versions_organization_id_version_key" ON "privacy_notice_versions"("organization_id", "version");

-- CreateIndex
CREATE INDEX "privacy_consents_organization_id_resident_id_idx" ON "privacy_consents"("organization_id", "resident_id");

-- CreateIndex
CREATE INDEX "privacy_consents_notice_version_id_idx" ON "privacy_consents"("notice_version_id");

-- CreateIndex
CREATE INDEX "privacy_consents_onboarding_id_idx" ON "privacy_consents"("onboarding_id");

-- AddForeignKey
ALTER TABLE "privacy_notice_versions" ADD CONSTRAINT "privacy_notice_versions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_consents" ADD CONSTRAINT "privacy_consents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_consents" ADD CONSTRAINT "privacy_consents_resident_id_fkey" FOREIGN KEY ("resident_id") REFERENCES "residents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_consents" ADD CONSTRAINT "privacy_consents_notice_version_id_fkey" FOREIGN KEY ("notice_version_id") REFERENCES "privacy_notice_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- RLS, checks, and append-only triggers for the new tenant-owned tables (mirrors prisma/rls/tenant-policies.sql).
ALTER TABLE "privacy_notice_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "privacy_notice_versions" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "privacy_notice_versions";
CREATE POLICY "tenant_isolation" ON "privacy_notice_versions"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "privacy_notice_versions" DROP CONSTRAINT IF EXISTS "privacy_notice_versions_version_positive";
ALTER TABLE "privacy_notice_versions" ADD CONSTRAINT "privacy_notice_versions_version_positive" CHECK (
  "version" >= 1
);

ALTER TABLE "privacy_consents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "privacy_consents" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "privacy_consents";
CREATE POLICY "tenant_isolation" ON "privacy_consents"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- One Residence Care agreement per resident and notice version (a double tap
-- keeps the first), and one staff attestation per onboarding and version.
DROP INDEX IF EXISTS "privacy_consents_one_app_consent_per_version";
CREATE UNIQUE INDEX "privacy_consents_one_app_consent_per_version"
  ON "privacy_consents" ("resident_id", "notice_version_id")
  WHERE "source" = 'TENANT_APP';

DROP INDEX IF EXISTS "privacy_consents_one_attestation_per_onboarding";
CREATE UNIQUE INDEX "privacy_consents_one_attestation_per_onboarding"
  ON "privacy_consents" ("onboarding_id", "resident_id", "notice_version_id")
  WHERE "onboarding_id" IS NOT NULL;

-- A published notice version and a recorded consent are evidence: nobody edits
-- or deletes them. A new notice is a new version, and withdrawing consent will
-- add a row. Same rule as the audit log, for every role the app connects as.
CREATE OR REPLACE FUNCTION "privacy_records_reject_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

DROP TRIGGER IF EXISTS "privacy_notice_versions_append_only" ON "privacy_notice_versions";
CREATE TRIGGER "privacy_notice_versions_append_only"
  BEFORE UPDATE OR DELETE ON "privacy_notice_versions"
  FOR EACH ROW EXECUTE FUNCTION "privacy_records_reject_change"();

DROP TRIGGER IF EXISTS "privacy_notice_versions_no_truncate" ON "privacy_notice_versions";
CREATE TRIGGER "privacy_notice_versions_no_truncate"
  BEFORE TRUNCATE ON "privacy_notice_versions"
  FOR EACH STATEMENT EXECUTE FUNCTION "privacy_records_reject_change"();

DROP TRIGGER IF EXISTS "privacy_consents_append_only" ON "privacy_consents";
CREATE TRIGGER "privacy_consents_append_only"
  BEFORE UPDATE OR DELETE ON "privacy_consents"
  FOR EACH ROW EXECUTE FUNCTION "privacy_records_reject_change"();

DROP TRIGGER IF EXISTS "privacy_consents_no_truncate" ON "privacy_consents";
CREATE TRIGGER "privacy_consents_no_truncate"
  BEFORE TRUNCATE ON "privacy_consents"
  FOR EACH STATEMENT EXECUTE FUNCTION "privacy_records_reject_change"();
