-- Additive migration: Independent Immutable IT Security Traces
-- Safe for PostgreSQL 17.11 (Supabase) and PostgreSQL 18 (local verification).
-- Preserves all existing tables and data cleanly.

CREATE TABLE IF NOT EXISTS "it_security_traces" (
    "id" TEXT NOT NULL,
    "trace_number" TEXT NOT NULL,
    "actor_id" TEXT,
    "actor_email" TEXT,
    "actor_name" TEXT,
    "actor_role" TEXT NOT NULL DEFAULT 'IT',
    "action" TEXT NOT NULL,
    "target_module" TEXT NOT NULL,
    "target_entity_type" TEXT,
    "target_record_id" TEXT,
    "strategy" TEXT,
    "reason" TEXT NOT NULL,
    "snapshot_before" JSONB,
    "changes_after" JSONB,
    "dependency_report" JSONB,
    "outcome" TEXT NOT NULL DEFAULT 'SUCCESS',
    "ip_address" TEXT,
    "user_agent" TEXT,
    "integrity_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "it_security_traces_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "it_security_traces_trace_number_key" ON "it_security_traces"("trace_number");
CREATE INDEX IF NOT EXISTS "it_security_traces_actor_id_idx" ON "it_security_traces"("actor_id");
CREATE INDEX IF NOT EXISTS "it_security_traces_action_idx" ON "it_security_traces"("action");
CREATE INDEX IF NOT EXISTS "it_security_traces_target_module_idx" ON "it_security_traces"("target_module");
CREATE INDEX IF NOT EXISTS "it_security_traces_target_record_id_idx" ON "it_security_traces"("target_record_id");
CREATE INDEX IF NOT EXISTS "it_security_traces_created_at_idx" ON "it_security_traces"("created_at");

-- Database-level immutability protection: prevents UPDATE, DELETE, and TRUNCATE on security traces
CREATE OR REPLACE FUNCTION prevent_it_security_trace_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'it_security_traces is immutable: % operations are forbidden', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS "trg_it_security_traces_immutable_row" ON "it_security_traces";
CREATE TRIGGER "trg_it_security_traces_immutable_row"
BEFORE UPDATE OR DELETE ON "it_security_traces"
FOR EACH ROW
EXECUTE FUNCTION prevent_it_security_trace_mutation();

DROP TRIGGER IF EXISTS "trg_it_security_traces_immutable_truncate" ON "it_security_traces";
CREATE TRIGGER "trg_it_security_traces_immutable_truncate"
BEFORE TRUNCATE ON "it_security_traces"
FOR EACH STATEMENT
EXECUTE FUNCTION prevent_it_security_trace_mutation();
