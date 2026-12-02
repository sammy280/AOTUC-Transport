-- Non-destructive archival table for legacy CH-* badge conversions to official AOTUC numbers
-- Preserves complete historical serials, exact signed QR payloads, Ed25519 signatures, keys, hashes, and timestamps.

-- Pre-flight duplicate checks on existing badge tables before introducing archival mapping constraints
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "driver_badges"
    WHERE "status" = 'ACTIF'
    GROUP BY "driver_id"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate ACTIF driver_badges detected for the same driver_id';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "drivers"
    WHERE "official_badge_number" IS NOT NULL
    GROUP BY "official_badge_number"
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Duplicate official_badge_number detected in drivers';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "badge_legacy_mappings" (
  "id" TEXT NOT NULL,
  "driver_id" TEXT NOT NULL,
  "badge_id" TEXT NOT NULL,
  "legacy_badge_number" TEXT NOT NULL,
  "official_badge_number" TEXT NOT NULL,
  "legacy_qr_payload" TEXT NOT NULL,
  "legacy_signature" TEXT NOT NULL,
  "legacy_key_id" TEXT NOT NULL,
  "legacy_data_hash" TEXT,
  "legacy_issued_at" TIMESTAMP(3) NOT NULL,
  "legacy_expires_at" TIMESTAMP(3) NOT NULL,
  "legacy_created_at" TIMESTAMP(3) NOT NULL,
  "commune_badge_code" TEXT NOT NULL,
  "is_provisional_commune" BOOLEAN NOT NULL DEFAULT false,
  "migrated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "badge_legacy_mappings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "badge_legacy_mappings_driver_id_fkey"
    FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "badge_legacy_mappings_badge_id_fkey"
    FOREIGN KEY ("badge_id") REFERENCES "driver_badges"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- Verify zero duplicates if table already pre-existed before creating unique indexes
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "badge_legacy_mappings" GROUP BY "badge_id" HAVING COUNT(*) > 1) THEN
    RAISE EXCEPTION 'Duplicate badge_id detected in badge_legacy_mappings';
  END IF;
  IF EXISTS (SELECT 1 FROM "badge_legacy_mappings" GROUP BY "legacy_badge_number" HAVING COUNT(*) > 1) THEN
    RAISE EXCEPTION 'Duplicate legacy_badge_number detected in badge_legacy_mappings';
  END IF;
  IF EXISTS (SELECT 1 FROM "badge_legacy_mappings" GROUP BY "legacy_qr_payload" HAVING COUNT(*) > 1) THEN
    RAISE EXCEPTION 'Duplicate legacy_qr_payload detected in badge_legacy_mappings';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "badge_legacy_mappings_badge_id_key"
  ON "badge_legacy_mappings"("badge_id");
CREATE UNIQUE INDEX IF NOT EXISTS "badge_legacy_mappings_legacy_badge_number_key"
  ON "badge_legacy_mappings"("legacy_badge_number");
CREATE UNIQUE INDEX IF NOT EXISTS "badge_legacy_mappings_legacy_qr_payload_key"
  ON "badge_legacy_mappings"("legacy_qr_payload");
CREATE INDEX IF NOT EXISTS "badge_legacy_mappings_driver_id_idx"
  ON "badge_legacy_mappings"("driver_id");
CREATE INDEX IF NOT EXISTS "badge_legacy_mappings_official_badge_number_idx"
  ON "badge_legacy_mappings"("official_badge_number");
CREATE INDEX IF NOT EXISTS "badge_legacy_mappings_legacy_signature_idx"
  ON "badge_legacy_mappings"("legacy_signature");
