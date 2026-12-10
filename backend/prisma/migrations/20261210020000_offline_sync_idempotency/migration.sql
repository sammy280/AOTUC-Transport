-- Additive Migration: Offline Sync & Registration Idempotency + Performance Indexes
-- Strictly additive & non-destructive: zero existing data or tables altered.

CREATE TABLE IF NOT EXISTS "offline_sync_mutations" (
    "id" TEXT NOT NULL,
    "client_mutation_id" TEXT NOT NULL,
    "device_id" TEXT,
    "agent_user_id" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "server_record_id" TEXT,
    "person_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SUCCEEDED',
    "documents_synced" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "offline_sync_mutations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "offline_sync_mutations_client_mutation_id_key" ON "offline_sync_mutations"("client_mutation_id");
CREATE INDEX IF NOT EXISTS "offline_sync_mutations_agent_user_id_idx" ON "offline_sync_mutations"("agent_user_id");
CREATE INDEX IF NOT EXISTS "offline_sync_mutations_server_record_id_idx" ON "offline_sync_mutations"("server_record_id");
CREATE INDEX IF NOT EXISTS "offline_sync_mutations_entity_type_idx" ON "offline_sync_mutations"("entity_type");

CREATE INDEX IF NOT EXISTS "audit_logs_action_target_record_id_idx" ON "audit_logs"("action", "target_record_id");
CREATE INDEX IF NOT EXISTS "documents_person_id_category_idx" ON "documents"("person_id", "category");
CREATE INDEX IF NOT EXISTS "documents_vehicle_id_category_idx" ON "documents"("vehicle_id", "category");
