-- Additive & Immutable Migration: IT Global Sync Control, Device Security & Append-Only Attempt Logs
-- Strictly safe for PostgreSQL 17.11 (Supabase) and PostgreSQL 18 (local verification).
-- Zero destructive DDL (no DROP TABLE, no TRUNCATE, no data mutation on existing tables).

CREATE TABLE IF NOT EXISTS "sync_devices" (
    "id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT 'MOBILE_FLUTTER',
    "app_version" TEXT,
    "device_model" TEXT,
    "last_agent_user_id" TEXT,
    "last_agent_name" TEXT,
    "commune_id" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_revoked" BOOLEAN NOT NULL DEFAULT false,
    "revoked_at" TIMESTAMP(3),
    "revoked_by_user_id" TEXT,
    "revocation_reason" TEXT,
    "deactivated_at" TIMESTAMP(3),
    "deactivated_by_user_id" TEXT,
    "deactivation_reason" TEXT,
    "is_online" BOOLEAN NOT NULL DEFAULT false,
    "socket_connected" BOOLEAN NOT NULL DEFAULT false,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_sync_at" TIMESTAMP(3),
    "sync_in_progress" BOOLEAN NOT NULL DEFAULT false,
    "pending_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "conflict_count" INTEGER NOT NULL DEFAULT 0,
    "synced_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sync_devices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sync_devices_device_id_key" ON "sync_devices"("device_id");
CREATE INDEX IF NOT EXISTS "sync_devices_is_online_last_seen_at_idx" ON "sync_devices"("is_online", "last_seen_at");
CREATE INDEX IF NOT EXISTS "sync_devices_is_active_is_revoked_idx" ON "sync_devices"("is_active", "is_revoked");
CREATE INDEX IF NOT EXISTS "sync_devices_last_agent_user_id_idx" ON "sync_devices"("last_agent_user_id");
CREATE INDEX IF NOT EXISTS "sync_devices_commune_id_idx" ON "sync_devices"("commune_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sync_devices_last_agent_user_id_fkey') THEN
    ALTER TABLE "sync_devices"
      ADD CONSTRAINT "sync_devices_last_agent_user_id_fkey"
      FOREIGN KEY ("last_agent_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "sync_device_sessions" (
    "id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_family" TEXT NOT NULL,
    "session_secret_hash" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "revoked_at" TIMESTAMP(3),
    "revoked_reason" TEXT,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sync_device_sessions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "sync_device_sessions_device_id_user_id_token_family_key"
  ON "sync_device_sessions"("device_id", "user_id", "token_family");
CREATE INDEX IF NOT EXISTS "sync_device_sessions_device_id_is_active_idx"
  ON "sync_device_sessions"("device_id", "is_active");
CREATE INDEX IF NOT EXISTS "sync_device_sessions_user_id_is_active_idx"
  ON "sync_device_sessions"("user_id", "is_active");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sync_device_sessions_device_id_fkey') THEN
    ALTER TABLE "sync_device_sessions"
      ADD CONSTRAINT "sync_device_sessions_device_id_fkey"
      FOREIGN KEY ("device_id") REFERENCES "sync_devices"("device_id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sync_device_sessions_user_id_fkey') THEN
    ALTER TABLE "sync_device_sessions"
      ADD CONSTRAINT "sync_device_sessions_user_id_fkey"
      FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "device_sync_queue_snapshots" (
    "id" TEXT NOT NULL,
    "device_id" TEXT NOT NULL,
    "agent_user_id" TEXT NOT NULL,
    "client_mutation_id" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "local_status" TEXT NOT NULL,
    "queue_source_kind" TEXT NOT NULL DEFAULT 'DEVICE_DECLARED',
    "display_label" TEXT NOT NULL,
    "commune_name" TEXT,
    "parent_client_mutation_id" TEXT,
    "documents_count" INTEGER NOT NULL DEFAULT 0,
    "has_photos" BOOLEAN NOT NULL DEFAULT false,
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "error_code" TEXT,
    "error_message" TEXT,
    "conflict_code" TEXT,
    "server_record_id" TEXT,
    "created_offline_at" TIMESTAMP(3) NOT NULL,
    "last_attempt_at" TIMESTAMP(3),
    "next_retry_at" TIMESTAMP(3),
    "reported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reconciled_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_sync_queue_snapshots_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "device_sync_queue_snapshots_device_id_agent_user_id_client_mutation_id_key"
  ON "device_sync_queue_snapshots"("device_id", "agent_user_id", "client_mutation_id");
CREATE INDEX IF NOT EXISTS "device_sync_queue_snapshots_agent_user_id_local_status_idx"
  ON "device_sync_queue_snapshots"("agent_user_id", "local_status");
CREATE INDEX IF NOT EXISTS "device_sync_queue_snapshots_entity_type_local_status_idx"
  ON "device_sync_queue_snapshots"("entity_type", "local_status");
CREATE INDEX IF NOT EXISTS "device_sync_queue_snapshots_client_mutation_id_idx"
  ON "device_sync_queue_snapshots"("client_mutation_id");
CREATE INDEX IF NOT EXISTS "device_sync_queue_snapshots_reported_at_idx"
  ON "device_sync_queue_snapshots"("reported_at");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'device_sync_queue_snapshots_device_id_fkey') THEN
    ALTER TABLE "device_sync_queue_snapshots"
      ADD CONSTRAINT "device_sync_queue_snapshots_device_id_fkey"
      FOREIGN KEY ("device_id") REFERENCES "sync_devices"("device_id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'device_sync_queue_snapshots_agent_user_id_fkey') THEN
    ALTER TABLE "device_sync_queue_snapshots"
      ADD CONSTRAINT "device_sync_queue_snapshots_agent_user_id_fkey"
      FOREIGN KEY ("agent_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "remote_sync_commands" (
    "id" TEXT NOT NULL,
    "idempotency_key" TEXT,
    "device_id" TEXT NOT NULL,
    "target_agent_user_id" TEXT,
    "requested_by_it_user_id" TEXT NOT NULL,
    "requested_by_it_email" TEXT NOT NULL,
    "command_type" TEXT NOT NULL,
    "client_generated_ids" JSONB,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED_OFFLINE',
    "allow_during_maintenance" BOOLEAN NOT NULL DEFAULT false,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "total_items" INTEGER NOT NULL DEFAULT 0,
    "processed_items" INTEGER NOT NULL DEFAULT 0,
    "accepted_count" INTEGER NOT NULL DEFAULT 0,
    "duplicate_count" INTEGER NOT NULL DEFAULT 0,
    "conflict_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "result_summary" JSONB,
    "dispatched_at" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "cancelled_by_user_id" TEXT,
    "cancel_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "remote_sync_commands_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "remote_sync_commands_idempotency_key_key"
  ON "remote_sync_commands"("idempotency_key");
CREATE UNIQUE INDEX IF NOT EXISTS "remote_sync_commands_one_active_per_device_key"
  ON "remote_sync_commands"("device_id")
  WHERE "status" IN ('QUEUED_OFFLINE', 'DISPATCHED', 'EXECUTING');
CREATE INDEX IF NOT EXISTS "remote_sync_commands_device_id_status_idx"
  ON "remote_sync_commands"("device_id", "status");
CREATE INDEX IF NOT EXISTS "remote_sync_commands_status_expires_at_idx"
  ON "remote_sync_commands"("status", "expires_at");
CREATE INDEX IF NOT EXISTS "remote_sync_commands_requested_by_it_user_id_idx"
  ON "remote_sync_commands"("requested_by_it_user_id");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'remote_sync_commands_device_id_fkey') THEN
    ALTER TABLE "remote_sync_commands"
      ADD CONSTRAINT "remote_sync_commands_device_id_fkey"
      FOREIGN KEY ("device_id") REFERENCES "sync_devices"("device_id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'remote_sync_commands_target_agent_user_id_fkey') THEN
    ALTER TABLE "remote_sync_commands"
      ADD CONSTRAINT "remote_sync_commands_target_agent_user_id_fkey"
      FOREIGN KEY ("target_agent_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'remote_sync_commands_requested_by_it_user_id_fkey') THEN
    ALTER TABLE "remote_sync_commands"
      ADD CONSTRAINT "remote_sync_commands_requested_by_it_user_id_fkey"
      FOREIGN KEY ("requested_by_it_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "sync_attempt_logs" (
    "id" TEXT NOT NULL,
    "command_id" TEXT,
    "device_id" TEXT,
    "agent_user_id" TEXT NOT NULL,
    "triggered_by_user_id" TEXT NOT NULL,
    "triggered_by_role" TEXT NOT NULL,
    "trigger_type" TEXT NOT NULL,
    "client_mutation_id" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "error_code" TEXT,
    "error_message" TEXT,
    "conflict_code" TEXT,
    "server_record_id" TEXT,
    "source_kind" TEXT NOT NULL DEFAULT 'SERVER_RECEIVED',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sync_attempt_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "sync_attempt_logs_client_mutation_id_created_at_idx"
  ON "sync_attempt_logs"("client_mutation_id", "created_at");
CREATE INDEX IF NOT EXISTS "sync_attempt_logs_device_id_created_at_idx"
  ON "sync_attempt_logs"("device_id", "created_at");
CREATE INDEX IF NOT EXISTS "sync_attempt_logs_agent_user_id_created_at_idx"
  ON "sync_attempt_logs"("agent_user_id", "created_at");
CREATE INDEX IF NOT EXISTS "sync_attempt_logs_outcome_created_at_idx"
  ON "sync_attempt_logs"("outcome", "created_at");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sync_attempt_logs_command_id_fkey') THEN
    ALTER TABLE "sync_attempt_logs"
      ADD CONSTRAINT "sync_attempt_logs_command_id_fkey"
      FOREIGN KEY ("command_id") REFERENCES "remote_sync_commands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- ==============================================================================
-- DATABASE-LEVEL IMMUTABILITY & APPEND-ONLY ENFORCEMENT
-- ==============================================================================

-- 1. sync_attempt_logs: strictly append-only (INSERT allowed, UPDATE/DELETE/TRUNCATE forbidden)
CREATE OR REPLACE FUNCTION prevent_sync_attempt_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'sync_attempt_logs is immutable append-only: % operations are forbidden', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS "trg_sync_attempt_logs_immutable_row" ON "sync_attempt_logs";
CREATE TRIGGER "trg_sync_attempt_logs_immutable_row"
BEFORE UPDATE OR DELETE ON "sync_attempt_logs"
FOR EACH ROW
EXECUTE FUNCTION prevent_sync_attempt_log_mutation();

DROP TRIGGER IF EXISTS "trg_sync_attempt_logs_immutable_truncate" ON "sync_attempt_logs";
CREATE TRIGGER "trg_sync_attempt_logs_immutable_truncate"
BEFORE TRUNCATE ON "sync_attempt_logs"
FOR EACH STATEMENT
EXECUTE FUNCTION prevent_sync_attempt_log_mutation();

-- 2. remote_sync_commands: historical IT commands can NEVER be deleted or truncated
CREATE OR REPLACE FUNCTION prevent_remote_sync_command_deletion()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'remote_sync_commands history cannot be deleted: % operations are forbidden', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS "trg_remote_sync_commands_no_delete" ON "remote_sync_commands";
CREATE TRIGGER "trg_remote_sync_commands_no_delete"
BEFORE DELETE ON "remote_sync_commands"
FOR EACH ROW
EXECUTE FUNCTION prevent_remote_sync_command_deletion();

DROP TRIGGER IF EXISTS "trg_remote_sync_commands_no_truncate" ON "remote_sync_commands";
CREATE TRIGGER "trg_remote_sync_commands_no_truncate"
BEFORE TRUNCATE ON "remote_sync_commands"
FOR EACH STATEMENT
EXECUTE FUNCTION prevent_remote_sync_command_deletion();

-- 3. sync_devices: physical deletion forbidden (must use logical is_active=false / is_revoked=true)
CREATE OR REPLACE FUNCTION prevent_sync_device_deletion()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'sync_devices cannot be physically deleted: use logical deactivation or revocation (% forbidden)', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS "trg_sync_devices_no_delete" ON "sync_devices";
CREATE TRIGGER "trg_sync_devices_no_delete"
BEFORE DELETE ON "sync_devices"
FOR EACH ROW
EXECUTE FUNCTION prevent_sync_device_deletion();

DROP TRIGGER IF EXISTS "trg_sync_devices_no_truncate" ON "sync_devices";
CREATE TRIGGER "trg_sync_devices_no_truncate"
BEFORE TRUNCATE ON "sync_devices"
FOR EACH STATEMENT
EXECUTE FUNCTION prevent_sync_device_deletion();
