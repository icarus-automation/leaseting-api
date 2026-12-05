-- CreateIndex
CREATE INDEX "parking_sessions_organization_id_entry_at_idx" ON "parking_sessions"("organization_id", "entry_at");

-- CreateIndex
CREATE INDEX "parking_sessions_organization_id_exit_at_idx" ON "parking_sessions"("organization_id", "exit_at");
