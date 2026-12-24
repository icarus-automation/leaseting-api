-- CreateEnum
CREATE TYPE "KitActionType" AS ENUM ('CREATE_BILL');

-- CreateEnum
CREATE TYPE "KitActionStatus" AS ENUM ('PENDING', 'CONFIRMED', 'CANCELLED');

-- CreateTable
CREATE TABLE "kit_action_proposals" (
    "id" TEXT NOT NULL,
    "type" "KitActionType" NOT NULL,
    "status" "KitActionStatus" NOT NULL DEFAULT 'PENDING',
    "payload" JSONB NOT NULL,
    "confirmed_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "requested_by_id" TEXT NOT NULL,
    "bill_id" TEXT,

    CONSTRAINT "kit_action_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "kit_action_proposals_bill_id_key" ON "kit_action_proposals"("bill_id");

-- CreateIndex
CREATE INDEX "kit_action_proposals_organization_id_created_at_idx" ON "kit_action_proposals"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "kit_action_proposals_conversation_id_status_idx" ON "kit_action_proposals"("conversation_id", "status");

-- CreateIndex
CREATE INDEX "kit_action_proposals_message_id_idx" ON "kit_action_proposals"("message_id");

-- AddForeignKey
ALTER TABLE "kit_action_proposals" ADD CONSTRAINT "kit_action_proposals_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_action_proposals" ADD CONSTRAINT "kit_action_proposals_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "kit_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_action_proposals" ADD CONSTRAINT "kit_action_proposals_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "kit_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_action_proposals" ADD CONSTRAINT "kit_action_proposals_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_action_proposals" ADD CONSTRAINT "kit_action_proposals_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Row level security (copied from prisma/rls/tenant-policies.sql).

ALTER TABLE "kit_action_proposals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "kit_action_proposals" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_isolation" ON "kit_action_proposals";
CREATE POLICY "tenant_isolation" ON "kit_action_proposals"
  USING ("organization_id" = current_setting('app.current_org_id', true))
  WITH CHECK ("organization_id" = current_setting('app.current_org_id', true));

-- A proposal is settled once: CONFIRMED carries its confirmation time, CANCELLED its
-- cancellation time, and PENDING neither.
ALTER TABLE "kit_action_proposals" DROP CONSTRAINT IF EXISTS "kit_action_proposals_settled_once";
ALTER TABLE "kit_action_proposals" ADD CONSTRAINT "kit_action_proposals_settled_once" CHECK (
  ("status" = 'PENDING' AND "confirmed_at" IS NULL AND "cancelled_at" IS NULL)
  OR ("status" = 'CONFIRMED' AND "confirmed_at" IS NOT NULL AND "cancelled_at" IS NULL)
  OR ("status" = 'CANCELLED' AND "cancelled_at" IS NOT NULL AND "confirmed_at" IS NULL)
);
