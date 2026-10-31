-- AlterEnum
ALTER TYPE "AuditAction" ADD VALUE 'MEMBER_PROPERTY_ACCESS_CHANGED';

-- AlterTable
ALTER TABLE "invitations" ADD COLUMN     "property_ids" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "kit_events" ADD COLUMN     "property_ids" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "members" ADD COLUMN     "last_active_at" TIMESTAMP(3),
ADD COLUMN     "property_ids" TEXT[] DEFAULT ARRAY[]::TEXT[];
