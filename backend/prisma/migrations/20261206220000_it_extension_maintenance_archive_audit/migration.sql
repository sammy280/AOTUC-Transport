-- Strictly additive, non-destructive migration for:
-- 1. Archive & restore support on users, drivers, owners, vehicles
-- 2. Persistent global maintenance mode state (system_maintenance_states)
-- 3. Global activity audit trail enrichments (audit_logs)

ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "is_archived" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "archived_by_user_id" TEXT,
  ADD COLUMN IF NOT EXISTS "archive_reason" TEXT;

CREATE INDEX IF NOT EXISTS "users_is_archived_idx" ON "users"("is_archived");

ALTER TABLE "drivers"
  ADD COLUMN IF NOT EXISTS "is_archived" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "archived_by_user_id" TEXT,
  ADD COLUMN IF NOT EXISTS "archive_reason" TEXT;

CREATE INDEX IF NOT EXISTS "drivers_is_archived_idx" ON "drivers"("is_archived");

ALTER TABLE "owners"
  ADD COLUMN IF NOT EXISTS "is_archived" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "archived_by_user_id" TEXT,
  ADD COLUMN IF NOT EXISTS "archive_reason" TEXT;

CREATE INDEX IF NOT EXISTS "owners_is_archived_idx" ON "owners"("is_archived");

ALTER TABLE "vehicles"
  ADD COLUMN IF NOT EXISTS "is_archived" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "archived_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "archived_by_user_id" TEXT,
  ADD COLUMN IF NOT EXISTS "archive_reason" TEXT;

CREATE INDEX IF NOT EXISTS "vehicles_is_archived_idx" ON "vehicles"("is_archived");

ALTER TABLE "audit_logs"
  ADD COLUMN IF NOT EXISTS "actor_role" TEXT,
  ADD COLUMN IF NOT EXISTS "target_entity_type" TEXT,
  ADD COLUMN IF NOT EXISTS "commune_id" TEXT,
  ADD COLUMN IF NOT EXISTS "commune_name" TEXT,
  ADD COLUMN IF NOT EXISTS "outcome" TEXT NOT NULL DEFAULT 'SUCCESS',
  ADD COLUMN IF NOT EXISTS "integrity_hash" TEXT;

CREATE INDEX IF NOT EXISTS "audit_logs_target_record_id_idx" ON "audit_logs"("target_record_id");
CREATE INDEX IF NOT EXISTS "audit_logs_commune_id_idx" ON "audit_logs"("commune_id");
CREATE INDEX IF NOT EXISTS "audit_logs_outcome_idx" ON "audit_logs"("outcome");

CREATE TABLE IF NOT EXISTS "system_maintenance_states" (
  "id" TEXT NOT NULL DEFAULT 'GLOBAL',
  "is_enabled" BOOLEAN NOT NULL DEFAULT false,
  "message" TEXT,
  "reason" TEXT,
  "started_at" TIMESTAMP(3),
  "expires_at" TIMESTAMP(3),
  "ended_at" TIMESTAMP(3),
  "activated_by_user_id" TEXT,
  "activated_by_name" TEXT,
  "deactivated_by_user_id" TEXT,
  "deactivated_by_name" TEXT,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "system_maintenance_states_pkey" PRIMARY KEY ("id")
);
