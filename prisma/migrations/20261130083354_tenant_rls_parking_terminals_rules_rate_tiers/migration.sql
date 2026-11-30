-- These five tenant tables had their policies in prisma/rls/tenant-policies.sql, but no
-- migration ever applied them. Production runs migrations only, as the table owner, so
-- every organization read every other organization's terminals, parking rules, and rate
-- plan tiers and overtime amounts. Copied from tenant-policies.sql.

ALTER TABLE "rate_plan_duration_tiers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_plan_duration_tiers" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "rate_plan_duration_tiers";
CREATE POLICY "tenant_isolation" ON "rate_plan_duration_tiers"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "rate_plan_duration_tier_amounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_plan_duration_tier_amounts" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "rate_plan_duration_tier_amounts";
CREATE POLICY "tenant_isolation" ON "rate_plan_duration_tier_amounts"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "rate_plan_overtime_amounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_plan_overtime_amounts" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "rate_plan_overtime_amounts";
CREATE POLICY "tenant_isolation" ON "rate_plan_overtime_amounts"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "parking_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_rules" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_rules";
CREATE POLICY "tenant_isolation" ON "parking_rules"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "parking_terminals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_terminals" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_terminals";
CREATE POLICY "tenant_isolation" ON "parking_terminals"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
