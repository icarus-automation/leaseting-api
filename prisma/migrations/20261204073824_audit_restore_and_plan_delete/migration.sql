-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditAction" ADD VALUE 'PROPERTY_RESTORED';
ALTER TYPE "AuditAction" ADD VALUE 'UNIT_RESTORED';
ALTER TYPE "AuditAction" ADD VALUE 'RATE_PLAN_DELETED';
