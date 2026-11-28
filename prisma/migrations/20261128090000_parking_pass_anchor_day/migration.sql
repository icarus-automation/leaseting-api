-- AlterTable
ALTER TABLE "parking_pass_payments" ADD COLUMN     "anchor_day" INTEGER;

-- Backfill. A run of paid months starts at a pass's first payment and at any payment
-- that does not start the day after the one before it, where a lapsed pass started
-- over. Each run is anchored on the day it started. The owner lifts FORCE for this
-- update only; the tenant policy itself stays in place.
ALTER TABLE "parking_pass_payments" NO FORCE ROW LEVEL SECURITY;

WITH "ordered" AS (
  SELECT
    "id",
    "pass_id",
    "period_start",
    "created_at",
    CASE
      WHEN LAG("period_end") OVER "by_pass" IS NULL THEN 1
      WHEN "period_start" <> LAG("period_end") OVER "by_pass" + 1 THEN 1
      ELSE 0
    END AS "starts_run"
  FROM "parking_pass_payments"
  WINDOW "by_pass" AS (PARTITION BY "pass_id" ORDER BY "period_start", "created_at")
),
"runs" AS (
  SELECT
    "id",
    "pass_id",
    "period_start",
    SUM("starts_run") OVER (PARTITION BY "pass_id" ORDER BY "period_start", "created_at") AS "run"
  FROM "ordered"
),
"anchors" AS (
  SELECT "id", MIN("period_start") OVER (PARTITION BY "pass_id", "run") AS "run_start"
  FROM "runs"
)
UPDATE "parking_pass_payments" AS "payment"
SET "anchor_day" = EXTRACT(DAY FROM "anchors"."run_start")::INTEGER
FROM "anchors"
WHERE "payment"."id" = "anchors"."id";

ALTER TABLE "parking_pass_payments" FORCE ROW LEVEL SECURITY;

ALTER TABLE "parking_pass_payments" ALTER COLUMN "anchor_day" SET NOT NULL;
