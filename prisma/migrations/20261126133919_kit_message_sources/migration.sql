-- AlterTable
ALTER TABLE "kit_messages" ADD COLUMN     "sources" JSONB NOT NULL DEFAULT '[]';
