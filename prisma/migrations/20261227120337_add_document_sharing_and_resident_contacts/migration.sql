-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditAction" ADD VALUE 'RESIDENT_DOCUMENT_SHARED';
ALTER TYPE "AuditAction" ADD VALUE 'RESIDENT_DOCUMENT_UNSHARED';

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "contact_phone" TEXT,
ADD COLUMN     "office_hours" TEXT;

-- AlterTable
ALTER TABLE "properties" ADD COLUMN     "contact_email" TEXT,
ADD COLUMN     "contact_name" TEXT,
ADD COLUMN     "contact_phone" TEXT,
ADD COLUMN     "office_hours" TEXT;

-- AlterTable
ALTER TABLE "resident_documents" ADD COLUMN     "shared_at" TIMESTAMP(3);
