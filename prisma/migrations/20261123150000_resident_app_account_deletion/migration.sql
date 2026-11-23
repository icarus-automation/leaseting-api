-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'RESIDENT_APP_ACCOUNT_DELETED';

-- AlterTable
ALTER TABLE "residents" ADD COLUMN     "app_account_deleted_at" TIMESTAMP(3);

-- A resident who deleted their app account and got a new login agrees to the
-- notice again from that login, so Residence Care agreements are one per
-- login and version. Each one names the login that agreed (mirrors
-- prisma/rls/tenant-policies.sql).
DROP INDEX IF EXISTS "privacy_consents_one_app_consent_per_version";
DROP INDEX IF EXISTS "privacy_consents_one_app_consent_per_login";
CREATE UNIQUE INDEX "privacy_consents_one_app_consent_per_login"
  ON "privacy_consents" ("resident_id", "notice_version_id", "recorded_by_id")
  WHERE "source" = 'TENANT_APP';

ALTER TABLE "privacy_consents" DROP CONSTRAINT IF EXISTS "privacy_consents_app_consent_has_login";
ALTER TABLE "privacy_consents" ADD CONSTRAINT "privacy_consents_app_consent_has_login" CHECK (
  "source" <> 'TENANT_APP' OR "recorded_by_id" IS NOT NULL
);
