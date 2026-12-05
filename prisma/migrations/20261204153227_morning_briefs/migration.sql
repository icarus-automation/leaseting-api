-- CreateEnum
CREATE TYPE "MorningBriefWriter" AS ENUM ('KIT', 'TEMPLATE');

-- AlterTable
ALTER TABLE "kit_messages" ADD COLUMN     "lookup_failed" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "morning_brief_settings" (
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "send_time" TEXT NOT NULL DEFAULT '06:00',
    "time_zone" TEXT NOT NULL DEFAULT 'Asia/Manila',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,

    CONSTRAINT "morning_brief_settings_pkey" PRIMARY KEY ("organization_id")
);

-- CreateTable
CREATE TABLE "morning_briefs" (
    "id" TEXT NOT NULL,
    "brief_date" DATE NOT NULL,
    "headline" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "writer" "MorningBriefWriter" NOT NULL,
    "generated_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "property_id" TEXT NOT NULL,

    CONSTRAINT "morning_briefs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "morning_brief_reads" (
    "read_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organization_id" TEXT NOT NULL,
    "brief_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,

    CONSTRAINT "morning_brief_reads_pkey" PRIMARY KEY ("brief_id","user_id")
);

-- CreateIndex
CREATE INDEX "morning_briefs_organization_id_brief_date_idx" ON "morning_briefs"("organization_id", "brief_date");

-- CreateIndex
CREATE UNIQUE INDEX "morning_briefs_property_id_brief_date_key" ON "morning_briefs"("property_id", "brief_date");

-- CreateIndex
CREATE INDEX "morning_brief_reads_user_id_idx" ON "morning_brief_reads"("user_id");

-- AddForeignKey
ALTER TABLE "morning_brief_settings" ADD CONSTRAINT "morning_brief_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "morning_briefs" ADD CONSTRAINT "morning_briefs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "morning_briefs" ADD CONSTRAINT "morning_briefs_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "morning_brief_reads" ADD CONSTRAINT "morning_brief_reads_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "morning_brief_reads" ADD CONSTRAINT "morning_brief_reads_brief_id_fkey" FOREIGN KEY ("brief_id") REFERENCES "morning_briefs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "morning_brief_reads" ADD CONSTRAINT "morning_brief_reads_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row level security (copied from prisma/rls/tenant-policies.sql).

ALTER TABLE "morning_brief_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "morning_brief_settings" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "morning_brief_settings";
CREATE POLICY "tenant_isolation" ON "morning_brief_settings"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- A time of day on a 24-hour clock, such as 06:00.
ALTER TABLE "morning_brief_settings" DROP CONSTRAINT IF EXISTS "morning_brief_settings_send_time_is_hh_mm";
ALTER TABLE "morning_brief_settings" ADD CONSTRAINT "morning_brief_settings_send_time_is_hh_mm" CHECK (
  "send_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
);

ALTER TABLE "morning_briefs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "morning_briefs" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "morning_briefs";
CREATE POLICY "tenant_isolation" ON "morning_briefs"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "morning_brief_reads" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "morning_brief_reads" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "morning_brief_reads";
CREATE POLICY "tenant_isolation" ON "morning_brief_reads"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
