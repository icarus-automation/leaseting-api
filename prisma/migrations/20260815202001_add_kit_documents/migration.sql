-- CreateEnum
CREATE TYPE "KitDocumentFormat" AS ENUM ('PDF', 'XLSX');

-- CreateEnum
CREATE TYPE "KitDocumentStatus" AS ENUM ('PENDING', 'READY', 'FAILED');

-- CreateTable
CREATE TABLE "kit_documents" (
    "id" TEXT NOT NULL,
    "status" "KitDocumentStatus" NOT NULL DEFAULT 'PENDING',
    "format" "KitDocumentFormat",
    "title" TEXT NOT NULL,
    "file_name" TEXT,
    "error" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organization_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,

    CONSTRAINT "kit_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "kit_documents_message_id_key" ON "kit_documents"("message_id");

-- CreateIndex
CREATE INDEX "kit_documents_organization_id_created_at_idx" ON "kit_documents"("organization_id", "created_at");

-- AddForeignKey
ALTER TABLE "kit_documents" ADD CONSTRAINT "kit_documents_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "kit_documents" ADD CONSTRAINT "kit_documents_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "kit_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
