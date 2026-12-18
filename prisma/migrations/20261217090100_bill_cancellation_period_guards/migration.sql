-- From prisma/rls/tenant-policies.sql: only bills that are not cancelled count toward
-- one bill per period, so a cancelled bill frees its period for a corrected bill.
-- Idempotent: each guard is dropped if present and built again.

-- One bill per billing source, type, and period, cancelled bills left out.
DROP INDEX IF EXISTS "bills_one_per_source_type_period";
CREATE UNIQUE INDEX "bills_one_per_source_type_period"
  ON "bills" ("lease_id", "ownership_id", "type", "billing_period") NULLS NOT DISTINCT
  WHERE "billing_period" IS NOT NULL AND "parking_pass_id" IS NULL AND "status" <> 'CANCELLED';

-- One parking pass bill per pass and month, cancelled bills left out. Replaces the
-- unique pair that counted every bill.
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
