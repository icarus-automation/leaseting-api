-- CreateTable
CREATE TABLE "kit_ai_calls" (
    "id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cached_tokens" INTEGER NOT NULL DEFAULT 0,
    "cost_usd" DECIMAL(12,6),
    "latency_ms" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "detail" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "organization_id" TEXT NOT NULL,

    CONSTRAINT "kit_ai_calls_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "kit_ai_calls_organization_id_created_at_idx" ON "kit_ai_calls"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "kit_ai_calls_organization_id_role_created_at_idx" ON "kit_ai_calls"("organization_id", "role", "created_at");

-- AddForeignKey
ALTER TABLE "kit_ai_calls" ADD CONSTRAINT "kit_ai_calls_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
