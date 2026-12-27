-- CreateEnum
CREATE TYPE "AnnouncementAudience" AS ENUM ('ORGANIZATION', 'PROPERTY', 'UNITS');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditAction" ADD VALUE 'ANNOUNCEMENT_CREATED';
ALTER TYPE "AuditAction" ADD VALUE 'ANNOUNCEMENT_EDITED';
ALTER TYPE "AuditAction" ADD VALUE 'ANNOUNCEMENT_PUBLISHED';
ALTER TYPE "AuditAction" ADD VALUE 'ANNOUNCEMENT_REMOVED';

-- AlterEnum
ALTER TYPE "AuditTargetType" ADD VALUE 'ANNOUNCEMENT';

-- CreateTable
CREATE TABLE "announcements" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "audience" "AnnouncementAudience" NOT NULL,
    "published_at" TIMESTAMP(3),
    "expires_on" DATE,
    "edited_at" TIMESTAMP(3),
    "removed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "property_id" TEXT,

    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "announcement_units" (
    "organization_id" TEXT NOT NULL,
    "announcement_id" TEXT NOT NULL,
    "unit_id" TEXT NOT NULL,

    CONSTRAINT "announcement_units_pkey" PRIMARY KEY ("announcement_id","unit_id")
);

-- CreateTable
CREATE TABLE "maintenance_request_comments" (
    "id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "is_internal" BOOLEAN NOT NULL,
    "by_resident" BOOLEAN NOT NULL,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organization_id" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "author_user_id" TEXT,

    CONSTRAINT "maintenance_request_comments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "announcements_organization_id_published_at_idx" ON "announcements"("organization_id", "published_at");

-- CreateIndex
CREATE INDEX "announcements_property_id_idx" ON "announcements"("property_id");

-- CreateIndex
CREATE INDEX "announcement_units_organization_id_idx" ON "announcement_units"("organization_id");

-- CreateIndex
CREATE INDEX "announcement_units_unit_id_idx" ON "announcement_units"("unit_id");

-- CreateIndex
CREATE INDEX "maintenance_request_comments_organization_id_idx" ON "maintenance_request_comments"("organization_id");

-- CreateIndex
CREATE INDEX "maintenance_request_comments_request_id_created_at_idx" ON "maintenance_request_comments"("request_id", "created_at");

-- CreateIndex
CREATE INDEX "maintenance_request_comments_author_user_id_idx" ON "maintenance_request_comments"("author_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_request_comments_request_id_author_user_id_idem_key" ON "maintenance_request_comments"("request_id", "author_user_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcement_units" ADD CONSTRAINT "announcement_units_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcement_units" ADD CONSTRAINT "announcement_units_announcement_id_fkey" FOREIGN KEY ("announcement_id") REFERENCES "announcements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "announcement_units" ADD CONSTRAINT "announcement_units_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_request_comments" ADD CONSTRAINT "maintenance_request_comments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_request_comments" ADD CONSTRAINT "maintenance_request_comments_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "maintenance_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_request_comments" ADD CONSTRAINT "maintenance_request_comments_author_user_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Row level security and checks, as in prisma/rls/tenant-policies.sql. Prisma has neither.

-- Building notices (src/modules/announcements).

ALTER TABLE "announcements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "announcements" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "announcements";
CREATE POLICY "tenant_isolation" ON "announcements"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- Only an organization-wide notice names no property. A property or units notice without one
-- would reach nobody it was meant for, and an organization-wide one with a property reads both ways.
ALTER TABLE "announcements" DROP CONSTRAINT IF EXISTS "announcements_audience_names_its_property";
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_audience_names_its_property" CHECK (
  ("audience" = 'ORGANIZATION') = ("property_id" IS NULL)
);

ALTER TABLE "announcement_units" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "announcement_units" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "announcement_units";
CREATE POLICY "tenant_isolation" ON "announcement_units"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "maintenance_request_comments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "maintenance_request_comments" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "maintenance_request_comments";
CREATE POLICY "tenant_isolation" ON "maintenance_request_comments"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- A resident cannot write a note that is hidden from them. A row that claims both was
-- built wrong, and the side it was meant for cannot be told.
ALTER TABLE "maintenance_request_comments" DROP CONSTRAINT IF EXISTS "maintenance_request_comments_internal_is_by_staff";
ALTER TABLE "maintenance_request_comments" ADD CONSTRAINT "maintenance_request_comments_internal_is_by_staff" CHECK (
  NOT ("is_internal" AND "by_resident")
);
