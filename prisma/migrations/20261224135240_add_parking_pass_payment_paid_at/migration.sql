-- AlterTable
ALTER TABLE "parking_pass_payments" ADD COLUMN     "paid_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Backfill. Every payment so far was entered when it was paid. The owner lifts FORCE for
-- this update only, or it would match no rows; the tenant policy itself stays in place.
ALTER TABLE "parking_pass_payments" NO FORCE ROW LEVEL SECURITY;

UPDATE "parking_pass_payments" SET "paid_at" = "created_at";

ALTER TABLE "parking_pass_payments" FORCE ROW LEVEL SECURITY;
