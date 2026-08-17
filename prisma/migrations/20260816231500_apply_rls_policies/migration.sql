-- Applies prisma/rls/tenant-policies.sql in full.
--
-- Re-applying the whole file (not just the tables added since the last RLS
-- migration) is deliberate: ENABLE/FORCE are no-ops when already set and every
-- policy is dropped before it is created, so this one migration leaves the
-- database in exactly the state of the source-of-truth file no matter which
-- earlier RLS migrations a given environment has seen.
--
-- New since the last RLS migration: property_types, tenant_documents,
-- kit_events, kit_conversations, kit_messages, kit_documents, kit_ai_calls.

ALTER TABLE "properties" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "properties" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "properties";
CREATE POLICY "tenant_isolation" ON "properties"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "floors" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "floors" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "floors";
CREATE POLICY "tenant_isolation" ON "floors"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "units" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "units" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "units";
CREATE POLICY "tenant_isolation" ON "units"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "tenants";
CREATE POLICY "tenant_isolation" ON "tenants"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "leases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "leases" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "leases";
CREATE POLICY "tenant_isolation" ON "leases"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "bills" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bills" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "bills";
CREATE POLICY "tenant_isolation" ON "bills"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "property_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "property_types" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "property_types";
CREATE POLICY "tenant_isolation" ON "property_types"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "tenant_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_documents" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "tenant_documents";
CREATE POLICY "tenant_isolation" ON "tenant_documents"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "payments";
CREATE POLICY "tenant_isolation" ON "payments"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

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

ALTER TABLE "tenant_onboardings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tenant_onboardings" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "tenant_onboardings";
CREATE POLICY "tenant_isolation" ON "tenant_onboardings"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "kit_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "kit_events" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "kit_events";
CREATE POLICY "tenant_isolation" ON "kit_events"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "kit_conversations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "kit_conversations" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "kit_conversations";
CREATE POLICY "tenant_isolation" ON "kit_conversations"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "kit_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "kit_messages" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "kit_messages";
CREATE POLICY "tenant_isolation" ON "kit_messages"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "kit_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "kit_documents" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "kit_documents";
CREATE POLICY "tenant_isolation" ON "kit_documents"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "kit_ai_calls" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "kit_ai_calls" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "kit_ai_calls";
CREATE POLICY "tenant_isolation" ON "kit_ai_calls"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
