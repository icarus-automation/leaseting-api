-- CreateEnum
CREATE TYPE "ParkingShiftStatus" AS ENUM ('OPEN', 'DECLARED', 'CONFIRMED');

-- CreateEnum
CREATE TYPE "ParkingSessionStatus" AS ENUM ('OPEN', 'PAID', 'VOID');

-- CreateTable
CREATE TABLE "parking_shifts" (
    "id" TEXT NOT NULL,
    "status" "ParkingShiftStatus" NOT NULL DEFAULT 'OPEN',
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "declared_at" TIMESTAMP(3),
    "confirmed_at" TIMESTAMP(3),
    "expected_cash" DECIMAL(12,2),
    "declared_cash" DECIMAL(12,2),
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "terminal_id" TEXT NOT NULL,
    "attendant_id" TEXT NOT NULL,
    "confirmed_by_id" TEXT,

    CONSTRAINT "parking_shifts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parking_sessions" (
    "id" TEXT NOT NULL,
    "ticket_code" TEXT NOT NULL,
    "plate_number" TEXT NOT NULL,
    "status" "ParkingSessionStatus" NOT NULL DEFAULT 'OPEN',
    "entry_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "exit_at" TIMESTAMP(3),
    "rate_plan_id" TEXT,
    "rate_plan_name" TEXT,
    "billed_minutes" INTEGER,
    "fee_amount" DECIMAL(12,2),
    "amount_tendered" DECIMAL(12,2),
    "change_given" DECIMAL(12,2),
    "voided_at" TIMESTAMP(3),
    "voided_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "terminal_id" TEXT NOT NULL,
    "vehicle_type_id" TEXT NOT NULL,
    "entry_shift_id" TEXT NOT NULL,
    "entry_attendant_id" TEXT NOT NULL,
    "exit_shift_id" TEXT,
    "exit_attendant_id" TEXT,

    CONSTRAINT "parking_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "parking_shifts_organization_id_idx" ON "parking_shifts"("organization_id");

-- CreateIndex
CREATE INDEX "parking_shifts_terminal_id_status_idx" ON "parking_shifts"("terminal_id", "status");

-- CreateIndex
CREATE INDEX "parking_shifts_attendant_id_status_idx" ON "parking_shifts"("attendant_id", "status");

-- CreateIndex
CREATE INDEX "parking_sessions_organization_id_idx" ON "parking_sessions"("organization_id");

-- CreateIndex
CREATE INDEX "parking_sessions_terminal_id_status_idx" ON "parking_sessions"("terminal_id", "status");

-- CreateIndex
CREATE INDEX "parking_sessions_organization_id_status_plate_number_idx" ON "parking_sessions"("organization_id", "status", "plate_number");

-- CreateIndex
CREATE INDEX "parking_sessions_entry_shift_id_idx" ON "parking_sessions"("entry_shift_id");

-- CreateIndex
CREATE INDEX "parking_sessions_exit_shift_id_idx" ON "parking_sessions"("exit_shift_id");

-- CreateIndex
CREATE INDEX "parking_sessions_vehicle_type_id_idx" ON "parking_sessions"("vehicle_type_id");

-- CreateIndex
CREATE INDEX "parking_sessions_rate_plan_id_idx" ON "parking_sessions"("rate_plan_id");

-- CreateIndex
CREATE UNIQUE INDEX "parking_sessions_organization_id_ticket_code_key" ON "parking_sessions"("organization_id", "ticket_code");

-- AddForeignKey
ALTER TABLE "parking_shifts" ADD CONSTRAINT "parking_shifts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_shifts" ADD CONSTRAINT "parking_shifts_terminal_id_fkey" FOREIGN KEY ("terminal_id") REFERENCES "parking_terminals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_shifts" ADD CONSTRAINT "parking_shifts_attendant_id_fkey" FOREIGN KEY ("attendant_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_shifts" ADD CONSTRAINT "parking_shifts_confirmed_by_id_fkey" FOREIGN KEY ("confirmed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_terminal_id_fkey" FOREIGN KEY ("terminal_id") REFERENCES "parking_terminals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_vehicle_type_id_fkey" FOREIGN KEY ("vehicle_type_id") REFERENCES "vehicle_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_rate_plan_id_fkey" FOREIGN KEY ("rate_plan_id") REFERENCES "rate_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_entry_shift_id_fkey" FOREIGN KEY ("entry_shift_id") REFERENCES "parking_shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_entry_attendant_id_fkey" FOREIGN KEY ("entry_attendant_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_exit_shift_id_fkey" FOREIGN KEY ("exit_shift_id") REFERENCES "parking_shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parking_sessions" ADD CONSTRAINT "parking_sessions_exit_attendant_id_fkey" FOREIGN KEY ("exit_attendant_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- RLS for the two new tenant-owned tables, copied from
-- prisma/rls/tenant-policies.sql (the source of truth). DROP POLICY IF EXISTS
-- keeps it safe to re-run.
ALTER TABLE "parking_shifts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_shifts" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_shifts";
CREATE POLICY "tenant_isolation" ON "parking_shifts"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- One till per gate. The service already refuses a second shift, but two
-- handhelds racing the same terminal would both pass that check; the database
-- is the only place the rule cannot be raced. Prisma has no partial-index
-- concept, which is why it lives here rather than in schema.prisma.
CREATE UNIQUE INDEX IF NOT EXISTS "parking_shifts_one_open_per_terminal"
  ON "parking_shifts" ("terminal_id")
  WHERE "status" = 'OPEN';

ALTER TABLE "parking_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "parking_sessions" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "parking_sessions";
CREATE POLICY "tenant_isolation" ON "parking_sessions"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));
