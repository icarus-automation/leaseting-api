-- Backfills deposit tracking for money recorded before the deposit ledger existed.
-- Marks the system Security Deposit item and its lease bills as deposits, opens a
-- ledger for each lease with a confirmed payment on one, records a HOLD for each such
-- payment, and sets every ledger's balance from its transactions.
--
-- Idempotent: running it again adds nothing twice, so it is safe through
-- `prisma migrate deploy` and safe to re-run by hand on the server, as the database
-- owner, with: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f migration.sql
--
-- Production applies migrations as the non-superuser database owner, and these tables
-- FORCE ROW LEVEL SECURITY with no organization set, which hides every row. FORCE is
-- lifted inside this transaction only and restored before it commits.

BEGIN;

ALTER TABLE "charge_items" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "bills" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "payments" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "deposit_ledgers" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "deposit_transactions" NO FORCE ROW LEVEL SECURITY;

-- 1. The system Security Deposit item is a refundable deposit. An item adopted from an
-- older same-named charge that is not one-time OTHER is left alone: a deposit must be.
UPDATE "charge_items"
SET "is_deposit" = true
WHERE "system_key" = 'SECURITY_DEPOSIT'
  AND "frequency" = 'ONE_TIME'
  AND "bill_type" = 'OTHER'
  AND NOT "is_deposit";

-- 2. Its lease bills are deposit bills. Onboarding deposit bills raised before charge
-- names were stored carry only the onboarding label, "Security deposit (N months rent)".
UPDATE "bills" AS b
SET "is_deposit" = true
WHERE NOT b."is_deposit"
  AND b."lease_id" IS NOT NULL
  AND b."type" = 'OTHER'
  AND (
    EXISTS (
      SELECT 1
      FROM "charge_items" AS ci
      WHERE ci."organization_id" = b."organization_id"
        AND ci."system_key" = 'SECURITY_DEPOSIT'
        AND ci."is_deposit"
        AND lower(ci."name") = lower(b."charge_name")
    )
    OR (b."charge_name" IS NULL AND b."notes" LIKE 'Security deposit (% rent)')
  );

-- 3. One ledger per lease with a confirmed (not voided) payment on a deposit bill.
INSERT INTO "deposit_ledgers" ("id", "held_balance", "created_at", "updated_at", "organization_id", "lease_id")
SELECT gen_random_uuid()::text, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, b."organization_id", b."lease_id"
FROM "bills" AS b
JOIN "payments" AS p ON p."bill_id" = b."id" AND p."voided_at" IS NULL
WHERE b."is_deposit"
GROUP BY b."organization_id", b."lease_id"
ON CONFLICT ("lease_id") DO NOTHING;

-- 4. A HOLD for each such payment that has none yet, dated when it was paid.
INSERT INTO "deposit_transactions" (
  "id", "type", "amount", "occurred_on", "note", "reference_no", "created_at",
  "organization_id", "ledger_id", "payment_id", "bill_id", "created_by_user_id", "created_by_name"
)
SELECT
  gen_random_uuid()::text, 'HOLD', p."amount", p."paid_on", 'Recorded before deposit tracking',
  p."acknowledgement_no", CURRENT_TIMESTAMP,
  p."organization_id", l."id", p."id", b."id", p."created_by_user_id", NULL
FROM "payments" AS p
JOIN "bills" AS b ON b."id" = p."bill_id" AND b."is_deposit"
JOIN "deposit_ledgers" AS l ON l."lease_id" = b."lease_id"
WHERE p."voided_at" IS NULL
ON CONFLICT ("payment_id") DO NOTHING;

-- 5. Each ledger holds the sum of its transactions' effects: holds add, refunds and
-- applications subtract, and a reversal undoes the transaction it reverses.
UPDATE "deposit_ledgers" AS l
SET "held_balance" = t."balance", "updated_at" = CURRENT_TIMESTAMP
FROM (
  SELECT
    d."ledger_id",
    SUM(
      CASE d."type"
        WHEN 'HOLD' THEN d."amount"
        WHEN 'REFUND' THEN -d."amount"
        WHEN 'APPLY_TO_BILL' THEN -d."amount"
        WHEN 'REVERSAL' THEN CASE r."type" WHEN 'HOLD' THEN -d."amount" ELSE d."amount" END
      END
    ) AS "balance"
  FROM "deposit_transactions" AS d
  LEFT JOIN "deposit_transactions" AS r ON r."id" = d."reversed_transaction_id"
  GROUP BY d."ledger_id"
) AS t
WHERE t."ledger_id" = l."id"
  AND l."held_balance" <> t."balance";

ALTER TABLE "charge_items" FORCE ROW LEVEL SECURITY;
ALTER TABLE "bills" FORCE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;
ALTER TABLE "deposit_ledgers" FORCE ROW LEVEL SECURITY;
ALTER TABLE "deposit_transactions" FORCE ROW LEVEL SECURITY;

COMMIT;
