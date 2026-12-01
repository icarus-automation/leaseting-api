-- The checks name CANCELLED, which Postgres cannot use in the transaction that
-- adds it, so they follow in their own migration (mirrors prisma/rls/tenant-policies.sql).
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
