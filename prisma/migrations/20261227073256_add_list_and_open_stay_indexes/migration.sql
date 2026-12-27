-- CreateIndex
CREATE INDEX "bills_organization_id_due_date_idx" ON "bills"("organization_id", "due_date");

-- CreateIndex
CREATE INDEX "parking_sessions_organization_id_updated_at_idx" ON "parking_sessions"("organization_id", "updated_at");

-- Prisma has no partial-index concept. Row level security keeps Postgres from searching an index by
-- an enum column (enum equality is not leakproof), so these find open and voided stays by their dates.
-- A query uses the first only when it repeats both conditions, as OPEN_STAY does.
CREATE INDEX IF NOT EXISTS "parking_sessions_open_idx"
  ON "parking_sessions" ("organization_id", "entry_at")
  WHERE "exit_at" IS NULL AND "voided_at" IS NULL;
CREATE INDEX IF NOT EXISTS "parking_sessions_voided_idx"
  ON "parking_sessions" ("organization_id", "voided_at")
  WHERE "voided_at" IS NOT NULL;
