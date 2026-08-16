-- RLS for the payments table — same tenant_isolation policy as every other
-- tenant-owned table (see prisma/rls/tenant-policies.sql, the source of truth).

ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "payments";
CREATE POLICY "tenant_isolation" ON "payments"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
