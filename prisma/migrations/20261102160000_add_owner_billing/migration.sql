-- Condo association-dues settings. Existing properties keep harmless defaults;
-- a dues run skips a condo until its relevant amount/rate is configured.
ALTER TABLE "properties"
  ADD COLUMN "dues_pricing_basis" "PricingBasis" NOT NULL DEFAULT 'FIXED',
  ADD COLUMN "dues_amount" DECIMAL(12,2),
  ADD COLUMN "dues_rate_per_sqm" DECIMAL(12,2),
  ADD COLUMN "dues_due_day" INTEGER NOT NULL DEFAULT 1;

-- Statements and resident payment submissions follow the same exactly-one
-- billing-source model as bills.
ALTER TABLE "soa_statements" ALTER COLUMN "lease_id" DROP NOT NULL;
ALTER TABLE "soa_statements" ADD COLUMN "ownership_id" TEXT;
ALTER TABLE "soa_statements"
  ADD CONSTRAINT "soa_statements_ownership_id_fkey"
  FOREIGN KEY ("ownership_id") REFERENCES "unit_ownerships"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "soa_statements"
  ADD CONSTRAINT "soa_statements_one_billing_source"
  CHECK (num_nonnulls("lease_id", "ownership_id") = 1);
CREATE INDEX "soa_statements_ownership_id_idx" ON "soa_statements"("ownership_id");

ALTER TABLE "payment_submissions" ALTER COLUMN "lease_id" DROP NOT NULL;
ALTER TABLE "payment_submissions" ADD COLUMN "ownership_id" TEXT;
ALTER TABLE "payment_submissions"
  ADD CONSTRAINT "payment_submissions_ownership_id_fkey"
  FOREIGN KEY ("ownership_id") REFERENCES "unit_ownerships"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_submissions"
  ADD CONSTRAINT "payment_submissions_one_billing_source"
  CHECK (num_nonnulls("lease_id", "ownership_id") = 1);
CREATE INDEX "payment_submissions_ownership_id_idx" ON "payment_submissions"("ownership_id");
