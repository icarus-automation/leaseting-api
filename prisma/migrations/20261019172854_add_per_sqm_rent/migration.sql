-- CreateEnum
CREATE TYPE "PricingBasis" AS ENUM ('FIXED', 'PER_SQM');

-- AlterTable
ALTER TABLE "leases" ADD COLUMN     "rent_floor_area_sqm" DECIMAL(10,2),
ADD COLUMN     "rent_pricing_basis" "PricingBasis" NOT NULL DEFAULT 'FIXED',
ADD COLUMN     "rent_rate_per_sqm" DECIMAL(12,2);

-- AlterTable
ALTER TABLE "properties" ADD COLUMN     "default_rate_per_sqm" DECIMAL(12,2);

-- AlterTable
ALTER TABLE "units" ADD COLUMN     "floor_area_sqm" DECIMAL(10,2),
ADD COLUMN     "pricing_basis" "PricingBasis" NOT NULL DEFAULT 'FIXED',
ADD COLUMN     "rate_per_sqm_override" DECIMAL(12,2);

ALTER TABLE "properties"
  ADD CONSTRAINT "properties_default_rate_per_sqm_nonnegative"
  CHECK ("default_rate_per_sqm" IS NULL OR "default_rate_per_sqm" >= 0);

ALTER TABLE "units"
  ADD CONSTRAINT "units_floor_area_positive"
  CHECK ("floor_area_sqm" IS NULL OR "floor_area_sqm" > 0);

ALTER TABLE "units"
  ADD CONSTRAINT "units_rate_override_nonnegative"
  CHECK ("rate_per_sqm_override" IS NULL OR "rate_per_sqm_override" >= 0);

ALTER TABLE "units"
  ADD CONSTRAINT "units_per_sqm_has_area"
  CHECK ("pricing_basis" <> 'PER_SQM' OR "floor_area_sqm" IS NOT NULL);

ALTER TABLE "leases"
  ADD CONSTRAINT "leases_rent_snapshot_shape"
  CHECK (
    (
      "rent_pricing_basis" = 'FIXED'
      AND "rent_floor_area_sqm" IS NULL
      AND "rent_rate_per_sqm" IS NULL
    )
    OR (
      "rent_pricing_basis" = 'PER_SQM'
      AND "rent_floor_area_sqm" IS NOT NULL
      AND "rent_rate_per_sqm" IS NOT NULL
      AND "rent_floor_area_sqm" > 0
      AND "rent_rate_per_sqm" >= 0
    )
  );
