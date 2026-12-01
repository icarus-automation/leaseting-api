-- AlterTable
ALTER TABLE "kit_messages" ADD COLUMN     "entities" JSONB NOT NULL DEFAULT '[]';
