-- RLS for the SOA + SMS tables — same tenant_isolation policy as every other
-- tenant-owned table (see prisma/rls/tenant-policies.sql, the source of truth).

ALTER TABLE "soa_statements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "soa_statements" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "soa_statements";
CREATE POLICY "tenant_isolation" ON "soa_statements"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "soa_counters" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "soa_counters" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "soa_counters";
CREATE POLICY "tenant_isolation" ON "soa_counters"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "sms_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sms_logs" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "sms_logs";
CREATE POLICY "tenant_isolation" ON "sms_logs"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
