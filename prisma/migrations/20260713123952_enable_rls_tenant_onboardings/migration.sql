-- RLS for tenant_onboardings (see prisma/rls/tenant-policies.sql).

ALTER TABLE "tenant_onboardings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_onboardings" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "tenant_onboardings";
CREATE POLICY "tenant_isolation" ON "tenant_onboardings"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
