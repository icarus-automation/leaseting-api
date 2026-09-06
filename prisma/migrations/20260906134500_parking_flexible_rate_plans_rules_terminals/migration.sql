-- Flexible rate plans (basis + increment), org parking rules, and terminals.
-- Existing HOURLY/DAILY/WEEKLY/MONTHLY rows are mapped rather than dropped:
--   HOURLY  → PER_HOUR × 1
--   DAILY   → PER_DAY × 1
--   WEEKLY  → PER_DAY × 7
--   MONTHLY → PER_DAY × 30
-- Prisma's default ALTER is DROP + ADD, which would lose billing_period.

CREATE TYPE "ParkingBillingBasis" AS ENUM ('PER_MINUTE', 'PER_HOUR', 'PER_DAY');

CREATE TYPE "ParkingRoundingMode" AS ENUM ('CEIL', 'NEAREST');

ALTER TABLE "rate_plans" ADD COLUMN "billing_basis" "ParkingBillingBasis";
ALTER TABLE "rate_plans" ADD COLUMN "increment" INTEGER NOT NULL DEFAULT 1;

UPDATE "rate_plans"
SET
  "billing_basis" = CASE "billing_period"::text
    WHEN 'HOURLY' THEN 'PER_HOUR'::"ParkingBillingBasis"
    WHEN 'DAILY' THEN 'PER_DAY'::"ParkingBillingBasis"
    WHEN 'WEEKLY' THEN 'PER_DAY'::"ParkingBillingBasis"
    WHEN 'MONTHLY' THEN 'PER_DAY'::"ParkingBillingBasis"
  END,
  "increment" = CASE "billing_period"::text
    WHEN 'HOURLY' THEN 1
    WHEN 'DAILY' THEN 1
    WHEN 'WEEKLY' THEN 7
    WHEN 'MONTHLY' THEN 30
    ELSE 1
  END;

ALTER TABLE "rate_plans" ALTER COLUMN "billing_basis" SET NOT NULL;
ALTER TABLE "rate_plans" DROP COLUMN "billing_period";

DROP TYPE "ParkingBillingPeriod";

CREATE TABLE "parking_rules" (
    "id" TEXT NOT NULL,
    "grace_minutes" INTEGER NOT NULL DEFAULT 0,
    "rounding_mode" "ParkingRoundingMode" NOT NULL DEFAULT 'CEIL',
    "lost_ticket_fee" DECIMAL(12,2),
    "default_transient_rate_plan_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,

    CONSTRAINT "parking_rules_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "parking_terminals" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "property_id" TEXT NOT NULL,

    CONSTRAINT "parking_terminals_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "parking_rules_organization_id_key" ON "parking_rules"("organization_id");

CREATE INDEX "parking_rules_default_transient_rate_plan_id_idx" ON "parking_rules"("default_transient_rate_plan_id");

CREATE INDEX "parking_terminals_organization_id_idx" ON "parking_terminals"("organization_id");

CREATE INDEX "parking_terminals_property_id_idx" ON "parking_terminals"("property_id");

CREATE UNIQUE INDEX "parking_terminals_property_id_name_key" ON "parking_terminals"("property_id", "name");

ALTER TABLE "parking_rules" ADD CONSTRAINT "parking_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "parking_rules" ADD CONSTRAINT "parking_rules_default_transient_rate_plan_id_fkey" FOREIGN KEY ("default_transient_rate_plan_id") REFERENCES "rate_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "parking_terminals" ADD CONSTRAINT "parking_terminals_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "parking_terminals" ADD CONSTRAINT "parking_terminals_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- One rules row per existing org. Default transient plan = shortest live slice
-- (hourly-style), not weekly/monthly. Matches seedOrgParkingCatalog.
INSERT INTO "parking_rules" (
  "id",
  "grace_minutes",
  "rounding_mode",
  "updated_at",
  "organization_id",
  "default_transient_rate_plan_id"
)
SELECT
  gen_random_uuid()::text,
  0,
  'CEIL',
  CURRENT_TIMESTAMP,
  o.id,
  (
    SELECT rp.id
    FROM "rate_plans" rp
    WHERE rp.organization_id = o.id
      AND rp.is_archived = false
    ORDER BY
      CASE rp.billing_basis
        WHEN 'PER_MINUTE' THEN 1
        WHEN 'PER_HOUR' THEN 60
        WHEN 'PER_DAY' THEN 1440
      END * rp.increment,
      rp.name
    LIMIT 1
  )
FROM "organizations" o
WHERE NOT EXISTS (
  SELECT 1 FROM "parking_rules" pr WHERE pr.organization_id = o.id
);

-- RLS for the new tenant-owned tables (mirrors prisma/rls/tenant-policies.sql).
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
