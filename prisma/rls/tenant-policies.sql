-- Row Level Security for tenant-owned tables.
--
-- Source of truth for RLS. NOT wired into any prisma-generated migration.sql —
-- Prisma has no @rls concept, so this lives in its own dedicated migration
-- created via:
--   bun x prisma migrate dev --create-only --name enable_rls_policies
-- Paste this file's contents into that empty migration.sql, then:
--   bun x prisma migrate dev
--
-- DROP POLICY IF EXISTS makes this file safe to re-run (e.g. copied into a
-- later migration after adding a new tenant-owned table) without a
-- "policy already exists" error.
--
-- FORCE makes the policy apply to the table owner too; superusers always
-- bypass RLS, so the app must connect as a non-superuser role (app_user)
-- for the policies to bite. current_setting(..., true) returns NULL when
-- app.current_org_id is unset, which matches zero rows: queries outside
-- TenantPrismaService see nothing instead of leaking across tenants.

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

ALTER TABLE "residents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "residents" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "residents";
CREATE POLICY "tenant_isolation" ON "residents"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "leases" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "leases" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "leases";
CREATE POLICY "tenant_isolation" ON "leases"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "unit_ownerships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "unit_ownerships" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "unit_ownerships";
CREATE POLICY "tenant_isolation" ON "unit_ownerships"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- One open ownership per unit. Ended rows stay in the table, so a resale can
-- store the transfer date on the closed end_date and the new start_date.
DROP INDEX IF EXISTS "unit_ownerships_one_current_per_unit";
CREATE UNIQUE INDEX "unit_ownerships_one_current_per_unit"
  ON "unit_ownerships" ("unit_id")
  WHERE "end_date" IS NULL;

ALTER TABLE "bills" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bills" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "bills";
CREATE POLICY "tenant_isolation" ON "bills"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- A bill belongs to a resident plus exactly one billing source, a lease or a
-- unit ownership. Prisma has no CHECK or partial-index concept, so these live here.
ALTER TABLE "bills" DROP CONSTRAINT IF EXISTS "bills_one_billing_source";
ALTER TABLE "bills" ADD CONSTRAINT "bills_one_billing_source" CHECK (
  num_nonnulls("lease_id", "ownership_id") = 1
);

-- One bill per billing source, type, and period. Bills without a period
-- (manual charges, late fees) are not limited here; a late fee is one per rent
-- bill through "source_rent_bill_id". NULLS NOT DISTINCT makes two ownership
-- bills for the same ownership, type, and period collide even though lease_id
-- is null on both. A lease bill and an ownership bill in the same period do not.
-- Parking pass bills are left out: two passes on one lease each bill their own
-- month, and "bills_one_per_pass_period" keeps one per pass. A cancelled bill
-- does not count, so a corrected bill can be raised for its period.
DROP INDEX IF EXISTS "bills_one_per_source_type_period";
CREATE UNIQUE INDEX "bills_one_per_source_type_period"
  ON "bills" ("lease_id", "ownership_id", "type", "billing_period") NULLS NOT DISTINCT
  WHERE "billing_period" IS NOT NULL AND "parking_pass_id" IS NULL AND "status" <> 'CANCELLED';

-- One parking pass bill per pass and month, cancelled bills left out.
DROP INDEX IF EXISTS "bills_parking_pass_id_billing_period_key";
DROP INDEX IF EXISTS "bills_one_per_pass_period";
CREATE UNIQUE INDEX "bills_one_per_pass_period"
  ON "bills" ("parking_pass_id", "billing_period")
  WHERE "parking_pass_id" IS NOT NULL AND "status" <> 'CANCELLED';

-- A cancelled bill always says when and why, and no other bill carries either.
ALTER TABLE "bills" DROP CONSTRAINT IF EXISTS "bills_cancellation_details";
ALTER TABLE "bills" ADD CONSTRAINT "bills_cancellation_details" CHECK (
  ("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL AND "cancellation_reason" IS NOT NULL)
  AND ("status" = 'CANCELLED' OR ("cancelled_by_user_id" IS NULL AND "cancelled_by_name" IS NULL))
);

ALTER TABLE "soa_statements" DROP CONSTRAINT IF EXISTS "soa_statements_one_billing_source";
ALTER TABLE "soa_statements" ADD CONSTRAINT "soa_statements_one_billing_source" CHECK (
  num_nonnulls("lease_id", "ownership_id") = 1
);

ALTER TABLE "payment_submissions" DROP CONSTRAINT IF EXISTS "payment_submissions_one_billing_source";
ALTER TABLE "payment_submissions" ADD CONSTRAINT "payment_submissions_one_billing_source" CHECK (
  num_nonnulls("lease_id", "ownership_id") = 1
);

ALTER TABLE "property_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "property_types" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "property_types";
CREATE POLICY "tenant_isolation" ON "property_types"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "resident_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "resident_documents" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "resident_documents";
CREATE POLICY "tenant_isolation" ON "resident_documents"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "payments";
CREATE POLICY "tenant_isolation" ON "payments"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- Only an online payment names a destination, and only a check payment carries
-- check details. The API also requires the destination on every new online
-- payment; ones recorded before destinations were linked have none.
ALTER TABLE "payments" DROP CONSTRAINT IF EXISTS "payments_method_details";
ALTER TABLE "payments" ADD CONSTRAINT "payments_method_details" CHECK (
  ("destination_id" IS NULL OR "method" = 'ONLINE')
  AND ("method" = 'CHECK' OR num_nonnulls("check_number", "check_bank", "check_date") = 0)
);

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

ALTER TABLE "acknowledgement_counters" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "acknowledgement_counters" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "acknowledgement_counters";
CREATE POLICY "tenant_isolation" ON "acknowledgement_counters"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "sms_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sms_logs" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "sms_logs";
CREATE POLICY "tenant_isolation" ON "sms_logs"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "resident_onboardings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "resident_onboardings" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "resident_onboardings";
CREATE POLICY "tenant_isolation" ON "resident_onboardings"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "charge_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "charge_items" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "charge_items";
CREATE POLICY "tenant_isolation" ON "charge_items"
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

ALTER TABLE "kit_action_proposals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "kit_action_proposals" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "kit_action_proposals";
CREATE POLICY "tenant_isolation" ON "kit_action_proposals"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- A proposal is settled once: CONFIRMED carries its confirmation time, CANCELLED its
-- cancellation time, and PENDING neither.
ALTER TABLE "kit_action_proposals" DROP CONSTRAINT IF EXISTS "kit_action_proposals_settled_once";
ALTER TABLE "kit_action_proposals" ADD CONSTRAINT "kit_action_proposals_settled_once" CHECK (
  ("status" = 'PENDING' AND "confirmed_at" IS NULL AND "cancelled_at" IS NULL)
  OR ("status" = 'CONFIRMED' AND "confirmed_at" IS NOT NULL AND "cancelled_at" IS NULL)
  OR ("status" = 'CANCELLED' AND "cancelled_at" IS NOT NULL AND "confirmed_at" IS NULL)
);

ALTER TABLE "resident_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "resident_accounts" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "resident_accounts";
CREATE POLICY "tenant_isolation" ON "resident_accounts"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "payment_destinations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_destinations" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "payment_destinations";
CREATE POLICY "tenant_isolation" ON "payment_destinations"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- Bank and e-wallet destinations carry an account name and number, crypto a
-- network and wallet address, never both.
ALTER TABLE "payment_destinations" DROP CONSTRAINT IF EXISTS "payment_destinations_type_fields";
ALTER TABLE "payment_destinations" ADD CONSTRAINT "payment_destinations_type_fields" CHECK (
  ("type" = 'CRYPTO'
    AND "network" IS NOT NULL AND "wallet_address" IS NOT NULL
    AND "account_name" IS NULL AND "account_number" IS NULL)
  OR ("type" <> 'CRYPTO'
    AND "account_name" IS NOT NULL AND "account_number" IS NOT NULL
    AND "network" IS NULL AND "wallet_address" IS NULL)
);

ALTER TABLE "payment_submissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_submissions" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "payment_submissions";
CREATE POLICY "tenant_isolation" ON "payment_submissions"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "vehicle_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "vehicle_types" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "vehicle_types";
CREATE POLICY "tenant_isolation" ON "vehicle_types"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "rate_plans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_plans" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "rate_plans";
CREATE POLICY "tenant_isolation" ON "rate_plans"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "rate_plan_amounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_plan_amounts" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "rate_plan_amounts";
CREATE POLICY "tenant_isolation" ON "rate_plan_amounts"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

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

ALTER TABLE "parking_shifts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_shifts" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_shifts";
CREATE POLICY "tenant_isolation" ON "parking_shifts"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- Prisma has no partial-index concept, so this unique lives here rather than in schema.prisma.
CREATE UNIQUE INDEX IF NOT EXISTS "parking_shifts_one_open_per_terminal"
  ON "parking_shifts" ("terminal_id")
  WHERE "status" = 'OPEN';

ALTER TABLE "parking_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_sessions" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_sessions";
CREATE POLICY "tenant_isolation" ON "parking_sessions"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- Prisma has no partial-index concept. Row level security keeps Postgres from searching an index by
-- an enum column (enum equality is not leakproof), so these find open and voided stays by their dates.
-- A query uses the first only when it repeats both conditions, as OPEN_STAY does.
CREATE INDEX IF NOT EXISTS "parking_sessions_open_idx"
  ON "parking_sessions" ("organization_id", "entry_at")
  WHERE "exit_at" IS NULL AND "voided_at" IS NULL;
CREATE INDEX IF NOT EXISTS "parking_sessions_voided_idx"
  ON "parking_sessions" ("organization_id", "voided_at")
  WHERE "voided_at" IS NOT NULL;

-- An exit is paid in cash, which names no destination and no reference, or online to a
-- destination with the last 4 characters of the payer's reference (the whole reference
-- is optional). Check and deposit never pay a gate fee.
ALTER TABLE "parking_sessions" DROP CONSTRAINT IF EXISTS "parking_sessions_payment_details";
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_payment_details" CHECK (
  (
    "payment_method" = 'CASH'
    AND num_nonnulls("payment_destination_id", "payment_destination_name", "payment_reference_last4", "payment_reference") = 0
  )
  OR (
    "payment_method" = 'ONLINE'
    AND "payment_destination_id" IS NOT NULL
    AND "payment_destination_name" IS NOT NULL
    AND "payment_reference_last4" ~ '^[A-Z0-9]{4}$'
  )
);

-- Only a verified shift has the cash its supervisor received.
ALTER TABLE "parking_shifts" DROP CONSTRAINT IF EXISTS "parking_shifts_received_when_verified";
ALTER TABLE "parking_shifts" ADD CONSTRAINT "parking_shifts_received_when_verified" CHECK (
  ("received_cash" IS NULL OR ("status" = 'CONFIRMED' AND "received_cash" >= 0))
  AND ("verify_note" IS NULL OR "received_cash" IS NOT NULL)
);

DROP INDEX IF EXISTS "payment_submissions_one_pending_per_bill";
CREATE UNIQUE INDEX "payment_submissions_one_pending_per_bill"
  ON "payment_submissions" ("bill_id")
  WHERE "status" = 'PENDING_REVIEW';

ALTER TABLE "late_fee_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "late_fee_rules" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "late_fee_rules";
CREATE POLICY "tenant_isolation" ON "late_fee_rules"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "late_fee_rules" DROP CONSTRAINT IF EXISTS "late_fee_rules_enabled_is_complete";
ALTER TABLE "late_fee_rules" ADD CONSTRAINT "late_fee_rules_enabled_is_complete" CHECK (
  NOT "is_enabled" OR (
    "charge_item_id" IS NOT NULL
    AND (
      ("basis" = 'FIXED' AND "fixed_amount" IS NOT NULL AND "fixed_amount" > 0)
      OR
      ("basis" = 'PERCENT' AND "percent_rate" IS NOT NULL AND "percent_rate" > 0 AND "percent_rate" <= 1)
    )
  )
);

ALTER TABLE "maintenance_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "maintenance_requests" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "maintenance_requests";
CREATE POLICY "tenant_isolation" ON "maintenance_requests"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- Prisma has no CHECK concept, so these constraints live here rather than in schema.prisma.
ALTER TABLE "maintenance_requests" DROP CONSTRAINT IF EXISTS "maintenance_requests_status_is_consistent";
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_status_is_consistent" CHECK (
  ("status" = 'OPEN' AND "started_at" IS NULL AND "resolved_at" IS NULL AND "resolve_note" IS NULL AND "reopened_at" IS NULL)
  OR
  -- Reopening keeps the last round's start and resolution on the row.
  ("status" = 'OPEN' AND "started_at" IS NOT NULL AND "resolved_at" IS NOT NULL AND "reopened_at" IS NOT NULL)
  OR
  ("status" = 'IN_PROGRESS' AND "started_at" IS NOT NULL AND "resolved_at" IS NULL AND "resolve_note" IS NULL AND "reopened_at" IS NULL)
  OR
  ("status" = 'IN_PROGRESS' AND "started_at" IS NOT NULL AND "resolved_at" IS NOT NULL AND "reopened_at" IS NOT NULL)
  OR
  ("status" = 'RESOLVED' AND "started_at" IS NOT NULL AND "resolved_at" IS NOT NULL)
  OR
  ("status" = 'CANCELLED')
);

-- Only a cancelled request carries a cancellation, and staff always give the tenant a reason.
ALTER TABLE "maintenance_requests" DROP CONSTRAINT IF EXISTS "maintenance_requests_cancellation_is_complete";
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_cancellation_is_complete" CHECK (
  ("status" = 'CANCELLED' AND "cancelled_at" IS NOT NULL AND ("cancelled_by_resident" OR "cancel_reason" IS NOT NULL))
  OR
  ("status" <> 'CANCELLED' AND "cancelled_at" IS NULL AND "cancel_reason" IS NULL)
);

ALTER TABLE "maintenance_requests" DROP CONSTRAINT IF EXISTS "maintenance_requests_reopening_has_note";
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_reopening_has_note" CHECK (
  ("reopened_at" IS NULL) = ("reopen_note" IS NULL)
);

ALTER TABLE "maintenance_requests" DROP CONSTRAINT IF EXISTS "maintenance_requests_at_most_three_photos";
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_at_most_three_photos" CHECK (
  cardinality("photo_keys") <= 3
  AND cardinality("resolution_photo_keys") <= 3
  AND cardinality("reopen_photo_keys") <= 3
);

ALTER TABLE "maintenance_requests" DROP CONSTRAINT IF EXISTS "maintenance_requests_one_residence";
ALTER TABLE "maintenance_requests" ADD CONSTRAINT "maintenance_requests_one_residence" CHECK (
  num_nonnulls("lease_id", "ownership_id") = 1
);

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

ALTER TABLE "audit_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_events" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "audit_events";
CREATE POLICY "tenant_isolation" ON "audit_events"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- The audit log is append-only for every role the app connects as. Prisma has
-- no trigger concept, so these live here rather than in schema.prisma.
CREATE OR REPLACE FUNCTION "audit_events_reject_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

DROP TRIGGER IF EXISTS "audit_events_append_only" ON "audit_events";
CREATE TRIGGER "audit_events_append_only"
  BEFORE UPDATE OR DELETE ON "audit_events"
  FOR EACH ROW EXECUTE FUNCTION "audit_events_reject_change"();

DROP TRIGGER IF EXISTS "audit_events_no_truncate" ON "audit_events";
CREATE TRIGGER "audit_events_no_truncate"
  BEFORE TRUNCATE ON "audit_events"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit_events_reject_change"();

ALTER TABLE "parking_pass_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_pass_settings" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_pass_settings";
CREATE POLICY "tenant_isolation" ON "parking_pass_settings"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "parking_pass_settings" DROP CONSTRAINT IF EXISTS "parking_pass_settings_grace_days_nonnegative";
ALTER TABLE "parking_pass_settings" ADD CONSTRAINT "parking_pass_settings_grace_days_nonnegative" CHECK (
  "grace_days" >= 0
);

ALTER TABLE "parking_pass_prices" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_pass_prices" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_pass_prices";
CREATE POLICY "tenant_isolation" ON "parking_pass_prices"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "parking_pass_prices" DROP CONSTRAINT IF EXISTS "parking_pass_prices_amount_positive";
ALTER TABLE "parking_pass_prices" ADD CONSTRAINT "parking_pass_prices_amount_positive" CHECK (
  "amount" > 0
);

ALTER TABLE "parking_passes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_passes" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_passes";
CREATE POLICY "tenant_isolation" ON "parking_passes"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- A pass may name a lease, an ownership, or neither. Never both.
ALTER TABLE "parking_passes" DROP CONSTRAINT IF EXISTS "parking_passes_one_holder_link";
ALTER TABLE "parking_passes" ADD CONSTRAINT "parking_passes_one_holder_link" CHECK (
  num_nonnulls("lease_id", "ownership_id") <= 1
);

-- Prisma has no partial-index concept. Ended passes keep the plate for history.
CREATE UNIQUE INDEX IF NOT EXISTS "parking_passes_one_open_per_plate"
  ON "parking_passes" ("property_id", "plate_key")
  WHERE "ended_at" IS NULL;

ALTER TABLE "parking_pass_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_pass_payments" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_pass_payments";
CREATE POLICY "tenant_isolation" ON "parking_pass_payments"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- As for payments, and an online pass payment names its destination unless the
-- month was paid through its PARKING_PASS bill, whose payment holds the destination.
ALTER TABLE "parking_pass_payments" DROP CONSTRAINT IF EXISTS "parking_pass_payments_cash_or_destination";
ALTER TABLE "parking_pass_payments" DROP CONSTRAINT IF EXISTS "parking_pass_payments_method_details";
ALTER TABLE "parking_pass_payments" ADD CONSTRAINT "parking_pass_payments_method_details" CHECK (
  ("destination_id" IS NULL OR "method" = 'ONLINE')
  AND ("method" <> 'ONLINE' OR "destination_id" IS NOT NULL OR "bill_id" IS NOT NULL)
  AND ("method" = 'CHECK' OR num_nonnulls("check_number", "check_bank", "check_date") = 0)
);

ALTER TABLE "parking_pass_payments" DROP CONSTRAINT IF EXISTS "parking_pass_payments_amount_positive";
ALTER TABLE "parking_pass_payments" ADD CONSTRAINT "parking_pass_payments_amount_positive" CHECK (
  "amount" > 0
);

ALTER TABLE "parking_pass_refunds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_pass_refunds" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_pass_refunds";
CREATE POLICY "tenant_isolation" ON "parking_pass_refunds"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "parking_pass_refunds" DROP CONSTRAINT IF EXISTS "parking_pass_refunds_amount_positive";
ALTER TABLE "parking_pass_refunds" ADD CONSTRAINT "parking_pass_refunds_amount_positive" CHECK (
  "amount" > 0
);

ALTER TABLE "privacy_notice_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "privacy_notice_versions" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "privacy_notice_versions";
CREATE POLICY "tenant_isolation" ON "privacy_notice_versions"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "privacy_notice_versions" DROP CONSTRAINT IF EXISTS "privacy_notice_versions_version_positive";
ALTER TABLE "privacy_notice_versions" ADD CONSTRAINT "privacy_notice_versions_version_positive" CHECK (
  "version" >= 1
);

ALTER TABLE "privacy_consents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "privacy_consents" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "privacy_consents";
CREATE POLICY "tenant_isolation" ON "privacy_consents"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- One Residence Care agreement per login and notice version (a double tap
-- keeps the first), and one staff attestation per onboarding and version. A
-- resident who deleted their app account and got a new login agrees again
-- from it, so each app agreement names the login that made it.
DROP INDEX IF EXISTS "privacy_consents_one_app_consent_per_version";
DROP INDEX IF EXISTS "privacy_consents_one_app_consent_per_login";
CREATE UNIQUE INDEX "privacy_consents_one_app_consent_per_login"
  ON "privacy_consents" ("resident_id", "notice_version_id", "recorded_by_id")
  WHERE "source" = 'TENANT_APP';

ALTER TABLE "privacy_consents" DROP CONSTRAINT IF EXISTS "privacy_consents_app_consent_has_login";
ALTER TABLE "privacy_consents" ADD CONSTRAINT "privacy_consents_app_consent_has_login" CHECK (
  "source" <> 'TENANT_APP' OR "recorded_by_id" IS NOT NULL
);

DROP INDEX IF EXISTS "privacy_consents_one_attestation_per_onboarding";
CREATE UNIQUE INDEX "privacy_consents_one_attestation_per_onboarding"
  ON "privacy_consents" ("onboarding_id", "resident_id", "notice_version_id")
  WHERE "onboarding_id" IS NOT NULL;

-- A published notice version and a recorded consent are evidence: nobody edits
-- or deletes them. A new notice is a new version, and withdrawing consent will
-- add a row. Same rule as the audit log, for every role the app connects as.
CREATE OR REPLACE FUNCTION "privacy_records_reject_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

DROP TRIGGER IF EXISTS "privacy_notice_versions_append_only" ON "privacy_notice_versions";
CREATE TRIGGER "privacy_notice_versions_append_only"
  BEFORE UPDATE OR DELETE ON "privacy_notice_versions"
  FOR EACH ROW EXECUTE FUNCTION "privacy_records_reject_change"();

DROP TRIGGER IF EXISTS "privacy_notice_versions_no_truncate" ON "privacy_notice_versions";
CREATE TRIGGER "privacy_notice_versions_no_truncate"
  BEFORE TRUNCATE ON "privacy_notice_versions"
  FOR EACH STATEMENT EXECUTE FUNCTION "privacy_records_reject_change"();

DROP TRIGGER IF EXISTS "privacy_consents_append_only" ON "privacy_consents";
CREATE TRIGGER "privacy_consents_append_only"
  BEFORE UPDATE OR DELETE ON "privacy_consents"
  FOR EACH ROW EXECUTE FUNCTION "privacy_records_reject_change"();

DROP TRIGGER IF EXISTS "privacy_consents_no_truncate" ON "privacy_consents";
CREATE TRIGGER "privacy_consents_no_truncate"
  BEFORE TRUNCATE ON "privacy_consents"
  FOR EACH STATEMENT EXECUTE FUNCTION "privacy_records_reject_change"();

-- A deposit bill is a refundable deposit raised under a lease, billed as OTHER. Its
-- payments are held on the lease's deposit ledger, so it never sits on an ownership.
ALTER TABLE "bills" DROP CONSTRAINT IF EXISTS "bills_deposit_is_lease_other";
ALTER TABLE "bills" ADD CONSTRAINT "bills_deposit_is_lease_other" CHECK (
  NOT "is_deposit" OR ("lease_id" IS NOT NULL AND "type" = 'OTHER')
);

-- Only a one-time charge billed as OTHER can be a refundable deposit.
ALTER TABLE "charge_items" DROP CONSTRAINT IF EXISTS "charge_items_deposit_is_one_time_other";
ALTER TABLE "charge_items" ADD CONSTRAINT "charge_items_deposit_is_one_time_other" CHECK (
  NOT "is_deposit" OR ("frequency" = 'ONE_TIME' AND "bill_type" = 'OTHER')
);

-- A property's late-fee override is all there or not there at all.
ALTER TABLE "properties" DROP CONSTRAINT IF EXISTS "properties_late_fee_override_is_complete";
ALTER TABLE "properties" ADD CONSTRAINT "properties_late_fee_override_is_complete" CHECK (
  ("late_fee_basis" IS NULL
    AND "late_fee_grace_days" IS NULL AND "late_fee_fixed_amount" IS NULL AND "late_fee_percent_rate" IS NULL)
  OR ("late_fee_basis" = 'FIXED' AND "late_fee_grace_days" IS NOT NULL AND "late_fee_grace_days" >= 0
    AND "late_fee_fixed_amount" IS NOT NULL AND "late_fee_fixed_amount" > 0 AND "late_fee_percent_rate" IS NULL)
  OR ("late_fee_basis" = 'PERCENT' AND "late_fee_grace_days" IS NOT NULL AND "late_fee_grace_days" >= 0
    AND "late_fee_percent_rate" IS NOT NULL AND "late_fee_percent_rate" > 0 AND "late_fee_percent_rate" <= 1 AND "late_fee_fixed_amount" IS NULL)
);

-- A lease's late-fee snapshot is whole or absent, and automatic late fees are only on
-- while a whole policy is copied onto the lease.
ALTER TABLE "leases" DROP CONSTRAINT IF EXISTS "leases_late_fee_policy_is_complete";
ALTER TABLE "leases" ADD CONSTRAINT "leases_late_fee_policy_is_complete" CHECK (
  ("late_fee_basis" IS NULL AND "late_fee_source" IS NULL AND "late_fee_grace_days" IS NULL
    AND "late_fee_fixed_amount" IS NULL AND "late_fee_percent_rate" IS NULL AND NOT "auto_late_fees_enabled")
  OR ("late_fee_basis" = 'FIXED' AND "late_fee_source" IS NOT NULL AND "late_fee_grace_days" IS NOT NULL AND "late_fee_grace_days" >= 0
    AND "late_fee_fixed_amount" IS NOT NULL AND "late_fee_fixed_amount" > 0 AND "late_fee_percent_rate" IS NULL)
  OR ("late_fee_basis" = 'PERCENT' AND "late_fee_source" IS NOT NULL AND "late_fee_grace_days" IS NOT NULL AND "late_fee_grace_days" >= 0
    AND "late_fee_percent_rate" IS NOT NULL AND "late_fee_percent_rate" > 0 AND "late_fee_percent_rate" <= 1 AND "late_fee_fixed_amount" IS NULL)
);

ALTER TABLE "deposit_ledgers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "deposit_ledgers" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "deposit_ledgers";
CREATE POLICY "tenant_isolation" ON "deposit_ledgers"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- Refunds and applications can never take more than a lease holds.
ALTER TABLE "deposit_ledgers" DROP CONSTRAINT IF EXISTS "deposit_ledgers_held_balance_not_negative";
ALTER TABLE "deposit_ledgers" ADD CONSTRAINT "deposit_ledgers_held_balance_not_negative" CHECK (
  "held_balance" >= 0
);

ALTER TABLE "deposit_transactions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "deposit_transactions" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "deposit_transactions";
CREATE POLICY "tenant_isolation" ON "deposit_transactions"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

ALTER TABLE "deposit_transactions" DROP CONSTRAINT IF EXISTS "deposit_transactions_amount_positive";
ALTER TABLE "deposit_transactions" ADD CONSTRAINT "deposit_transactions_amount_positive" CHECK (
  "amount" > 0
);

-- A hold and an application name their payment and bill; a refund names neither; a
-- reversal names only the transaction it undoes.
ALTER TABLE "deposit_transactions" DROP CONSTRAINT IF EXISTS "deposit_transactions_links";
ALTER TABLE "deposit_transactions" ADD CONSTRAINT "deposit_transactions_links" CHECK (
  ("type" IN ('HOLD', 'APPLY_TO_BILL')
    AND "payment_id" IS NOT NULL AND "bill_id" IS NOT NULL AND "reversed_transaction_id" IS NULL)
  OR ("type" = 'REFUND'
    AND "payment_id" IS NULL AND "bill_id" IS NULL AND "reversed_transaction_id" IS NULL)
  OR ("type" = 'REVERSAL'
    AND "payment_id" IS NULL AND "bill_id" IS NULL AND "reversed_transaction_id" IS NOT NULL)
);

-- The deposit ledger is append-only for every role the app connects as: a mistake is
-- undone by a REVERSAL row, never by editing or deleting one.
CREATE OR REPLACE FUNCTION "deposit_transactions_reject_change"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'deposit_transactions is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

DROP TRIGGER IF EXISTS "deposit_transactions_append_only" ON "deposit_transactions";
CREATE TRIGGER "deposit_transactions_append_only"
  BEFORE UPDATE OR DELETE ON "deposit_transactions"
  FOR EACH ROW EXECUTE FUNCTION "deposit_transactions_reject_change"();

DROP TRIGGER IF EXISTS "deposit_transactions_no_truncate" ON "deposit_transactions";
CREATE TRIGGER "deposit_transactions_no_truncate"
  BEFORE TRUNCATE ON "deposit_transactions"
  FOR EACH STATEMENT EXECUTE FUNCTION "deposit_transactions_reject_change"();

-- Morning briefs (src/modules/morning-briefs).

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
