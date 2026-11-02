-- A condo owner with no active lease files maintenance requests through their
-- unit ownership. Each request belongs to exactly one residence: a lease or an
-- ownership, the same model bills and payment submissions use.
ALTER TABLE "maintenance_requests" ALTER COLUMN "lease_id" DROP NOT NULL;
ALTER TABLE "maintenance_requests" ADD COLUMN "ownership_id" TEXT;
ALTER TABLE "maintenance_requests"
  ADD CONSTRAINT "maintenance_requests_ownership_id_fkey"
  FOREIGN KEY ("ownership_id") REFERENCES "unit_ownerships"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "maintenance_requests"
  ADD CONSTRAINT "maintenance_requests_one_residence"
  CHECK (num_nonnulls("lease_id", "ownership_id") = 1);
CREATE INDEX "maintenance_requests_ownership_id_idx" ON "maintenance_requests"("ownership_id");
