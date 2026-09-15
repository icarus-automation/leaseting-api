-- CreateEnum
CREATE TYPE "MaintenanceRequestStatus" AS ENUM ('OPEN', 'IN_PROGRESS', 'RESOLVED');

-- CreateTable
CREATE TABLE "maintenance_requests" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "status" "MaintenanceRequestStatus" NOT NULL DEFAULT 'OPEN',
    "photo_keys" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "resolve_note" TEXT,
    "started_at" TIMESTAMP(3),
    "resolved_at" TIMESTAMP(3),
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "lease_id" TEXT NOT NULL,
    "unit_id" TEXT NOT NULL,
    "started_by_user_id" TEXT,
    "resolved_by_user_id" TEXT,

    CONSTRAINT "maintenance_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "maintenance_requests_organization_id_status_created_at_idx" ON "maintenance_requests"("organization_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "maintenance_requests_tenant_id_created_at_idx" ON "maintenance_requests"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "maintenance_requests_lease_id_idx" ON "maintenance_requests"("lease_id");

-- CreateIndex
CREATE INDEX "maintenance_requests_unit_id_idx" ON "maintenance_requests"("unit_id");

-- CreateIndex
CREATE INDEX "maintenance_requests_started_by_user_id_idx" ON "maintenance_requests"("started_by_user_id");

-- CreateIndex
CREATE INDEX "maintenance_requests_resolved_by_user_id_idx" ON "maintenance_requests"("resolved_by_user_id");

-- CreateIndex
CREATE UNIQUE INDEX "maintenance_requests_tenant_id_idempotency_key_key" ON "maintenance_requests"("tenant_id", "idempotency_key");

-- AddForeignKey
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_lease_id_fkey" FOREIGN KEY ("lease_id") REFERENCES "leases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_unit_id_fkey" FOREIGN KEY ("unit_id") REFERENCES "units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_started_by_user_id_fkey" FOREIGN KEY ("started_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_resolved_by_user_id_fkey" FOREIGN KEY ("resolved_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- RLS for the new tenant-owned table (mirrors prisma/rls/tenant-policies.sql).
ALTER TABLE "maintenance_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "maintenance_requests" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "maintenance_requests";
CREATE POLICY "tenant_isolation" ON "maintenance_requests"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "maintenance_requests" DROP CONSTRAINT IF EXISTS "maintenance_requests_status_is_consistent";
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_status_is_consistent" CHECK (
  ("status" = 'OPEN' AND "started_at" IS NULL AND "resolved_at" IS NULL AND "resolve_note" IS NULL)
  OR
  ("status" = 'IN_PROGRESS' AND "started_at" IS NOT NULL AND "resolved_at" IS NULL AND "resolve_note" IS NULL)
  OR
  ("status" = 'RESOLVED' AND "started_at" IS NOT NULL AND "resolved_at" IS NOT NULL)
);

ALTER TABLE "maintenance_requests" DROP CONSTRAINT IF EXISTS "maintenance_requests_at_most_three_photos";
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_at_most_three_photos" CHECK (
  cardinality("photo_keys") <= 3
);
