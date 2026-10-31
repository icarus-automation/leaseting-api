-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AuditAction" ADD VALUE 'ROLE_CREATED';
ALTER TYPE "AuditAction" ADD VALUE 'ROLE_UPDATED';
ALTER TYPE "AuditAction" ADD VALUE 'ROLE_DUPLICATED';
ALTER TYPE "AuditAction" ADD VALUE 'ROLE_ACTIVATED';
ALTER TYPE "AuditAction" ADD VALUE 'ROLE_DEACTIVATED';
ALTER TYPE "AuditAction" ADD VALUE 'ROLE_DELETED';

-- AlterEnum
ALTER TYPE "AuditTargetType" ADD VALUE 'ROLE';

-- CreateTable
CREATE TABLE "organization_roles" (
    "id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "permission" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,

    CONSTRAINT "organization_roles_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organization_roles_organization_id_role_key" ON "organization_roles"("organization_id", "role");

-- CreateIndex
CREATE UNIQUE INDEX "organization_roles_organization_id_name_key_key" ON "organization_roles"("organization_id", "name_key");

-- AddForeignKey
ALTER TABLE "organization_roles" ADD CONSTRAINT "organization_roles_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
