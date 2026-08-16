-- CreateEnum
CREATE TYPE "KitChatRole" AS ENUM ('USER', 'ASSISTANT');

-- CreateTable
CREATE TABLE "kit_conversations" (
    "title" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,

    CONSTRAINT "kit_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "kit_messages" (
    "id" TEXT NOT NULL,
    "role" "KitChatRole" NOT NULL,
    "content" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organization_id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,

    CONSTRAINT "kit_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "kit_conversations_organization_id_user_id_updated_at_idx" ON "kit_conversations"("organization_id", "user_id", "updated_at");

-- CreateIndex
CREATE INDEX "kit_messages_conversation_id_created_at_idx" ON "kit_messages"("conversation_id", "created_at");

-- AddForeignKey
ALTER TABLE "kit_conversations" ADD CONSTRAINT "kit_conversations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_conversations" ADD CONSTRAINT "kit_conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_messages" ADD CONSTRAINT "kit_messages_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_messages" ADD CONSTRAINT "kit_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "kit_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
