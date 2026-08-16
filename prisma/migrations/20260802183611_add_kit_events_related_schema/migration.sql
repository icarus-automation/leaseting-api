-- CreateEnum
CREATE TYPE "KitEventType" AS ENUM ('RENT_OVERDUE', 'LEASE_EXPIRING', 'UNIT_VACANT');

-- CreateEnum
CREATE TYPE "KitSeverity" AS ENUM ('INFO', 'WARNING', 'URGENT');

-- CreateEnum
CREATE TYPE "KitEventStatus" AS ENUM ('ACTIVE', 'DISMISSED', 'RESOLVED');

-- CreateTable
CREATE TABLE "kit_events" (
    "id" TEXT NOT NULL,
    "type" "KitEventType" NOT NULL,
    "severity" "KitSeverity" NOT NULL,
    "status" "KitEventStatus" NOT NULL DEFAULT 'ACTIVE',
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "flavor" TEXT,
    "rank" INTEGER NOT NULL,
    "dismissed_at" TIMESTAMP(3),
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "dismissed_by_id" TEXT,

    CONSTRAINT "kit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "kit_events_organization_id_status_rank_idx" ON "kit_events"("organization_id", "status", "rank");

-- CreateIndex
CREATE UNIQUE INDEX "kit_events_organization_id_dedupe_key_key" ON "kit_events"("organization_id", "dedupe_key");

-- AddForeignKey
ALTER TABLE "kit_events" ADD CONSTRAINT "kit_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_events" ADD CONSTRAINT "kit_events_dismissed_by_id_fkey" FOREIGN KEY ("dismissed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
