-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditAction" ADD VALUE 'MAINTENANCE_REQUEST_STARTED';
ALTER TYPE "AuditAction" ADD VALUE 'MAINTENANCE_REQUEST_RESOLVED';
ALTER TYPE "AuditAction" ADD VALUE 'MAINTENANCE_REQUEST_CANCELLED';
ALTER TYPE "AuditAction" ADD VALUE 'MAINTENANCE_REQUEST_REOPENED';

-- AlterEnum
ALTER TYPE "AuditTargetType" ADD VALUE 'MAINTENANCE_REQUEST';

-- AlterEnum
ALTER TYPE "MaintenanceRequestStatus" ADD VALUE 'CANCELLED';

-- AlterTable
ALTER TABLE "maintenance_requests" ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancelled_at" TIMESTAMP(3),
ADD COLUMN     "cancelled_by_resident" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "cancelled_by_user_id" TEXT,
ADD COLUMN     "reopen_note" TEXT,
ADD COLUMN     "reopen_photo_keys" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "reopened_at" TIMESTAMP(3),
ADD COLUMN     "reopened_by_resident" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reopened_by_user_id" TEXT,
ADD COLUMN     "resolution_photo_keys" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "maintenance_request_rounds" (
    "id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL,
    "resolved_at" TIMESTAMP(3) NOT NULL,
    "resolve_note" TEXT,
    "resolution_photo_keys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reopened_at" TIMESTAMP(3) NOT NULL,
    "reopen_note" TEXT NOT NULL,
    "reopen_photo_keys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "reopened_by_resident" BOOLEAN NOT NULL,
    "organization_id" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "started_by_user_id" TEXT,
    "resolved_by_user_id" TEXT,
    "reopened_by_user_id" TEXT,

    CONSTRAINT "maintenance_request_rounds_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "maintenance_request_rounds_organization_id_idx" ON "maintenance_request_rounds"("organization_id");

-- CreateIndex
CREATE INDEX "maintenance_request_rounds_request_id_reopened_at_idx" ON "maintenance_request_rounds"("request_id", "reopened_at");

-- CreateIndex
CREATE INDEX "maintenance_request_rounds_started_by_user_id_idx" ON "maintenance_request_rounds"("started_by_user_id");

-- CreateIndex
CREATE INDEX "maintenance_request_rounds_resolved_by_user_id_idx" ON "maintenance_request_rounds"("resolved_by_user_id");

-- CreateIndex
CREATE INDEX "maintenance_request_rounds_reopened_by_user_id_idx" ON "maintenance_request_rounds"("reopened_by_user_id");

-- CreateIndex
CREATE INDEX "maintenance_requests_cancelled_by_user_id_idx" ON "maintenance_requests"("cancelled_by_user_id");

-- CreateIndex
CREATE INDEX "maintenance_requests_reopened_by_user_id_idx" ON "maintenance_requests"("reopened_by_user_id");

-- AddForeignKey
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_cancelled_by_user_id_fkey" FOREIGN KEY ("cancelled_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_reopened_by_user_id_fkey" FOREIGN KEY ("reopened_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_request_rounds" ADD CONSTRAINT "maintenance_request_rounds_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_request_rounds" ADD CONSTRAINT "maintenance_request_rounds_request_id_fkey" FOREIGN KEY ("request_id") REFERENCES "maintenance_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_request_rounds" ADD CONSTRAINT "maintenance_request_rounds_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_request_rounds" ADD CONSTRAINT "maintenance_request_rounds_resolved_by_user_id_fkey" FOREIGN KEY ("resolved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_request_rounds" ADD CONSTRAINT "maintenance_request_rounds_reopened_by_user_id_fkey" FOREIGN KEY ("reopened_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- RLS for the new tenant-owned table (mirrors prisma/rls/tenant-policies.sql).
ALTER TABLE "maintenance_request_rounds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "maintenance_request_rounds" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "maintenance_request_rounds";
CREATE POLICY "tenant_isolation" ON "maintenance_request_rounds"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "maintenance_request_rounds" DROP CONSTRAINT IF EXISTS "maintenance_request_rounds_at_most_three_photos";
ALTER TABLE "maintenance_request_rounds" ADD CONSTRAINT "maintenance_request_rounds_at_most_three_photos" CHECK (
  cardinality("resolution_photo_keys") <= 3 AND cardinality("reopen_photo_keys") <= 3
);
