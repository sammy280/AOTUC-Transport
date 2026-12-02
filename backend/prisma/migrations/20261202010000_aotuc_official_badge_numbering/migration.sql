-- Non-destructive additive migration for Official AOTUC Chauffeur Badge Numbering
-- Format: CODE_COMMUNE-ANNÉE-MOIS-NUMÉRO_SÉQUENTIEL (e.g. MA-2026-12-00001)
-- Preserves all existing driver_badges rows, legacy CH-* serials, and Ed25519 QR signatures.

-- 1. Add unique 2-letter badge_code column on communes (preserving 3-letter communes.code)
ALTER TABLE "communes" ADD COLUMN IF NOT EXISTS "badge_code" TEXT;

UPDATE "communes"
SET "badge_code" = CASE "code"
  WHEN 'KLM' THEN 'KL'
  WHEN 'DXN' THEN 'DI'
  WHEN 'MTM' THEN 'MT'
  WHEN 'RTM' THEN 'RA'
  WHEN 'MTT' THEN 'MA'
  WHEN 'KSS' THEN 'KS'
  WHEN 'GBS' THEN 'GB'
  WHEN 'TMB' THEN 'TO'
  WHEN 'LBN' THEN 'LA'
  WHEN 'SNF' THEN 'SO'
  WHEN 'KGB' THEN 'KG'
  WHEN 'SNY' THEN 'SA'
  WHEN 'MNH' THEN 'MN'
  ELSE "badge_code"
END
WHERE "badge_code" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "communes_badge_code_key" ON "communes"("badge_code");

-- 2. Add permanent official_badge_number on drivers and safely backfill from existing non-rejected badges
ALTER TABLE "drivers" ADD COLUMN IF NOT EXISTS "official_badge_number" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "drivers_official_badge_number_key" ON "drivers"("official_badge_number");

UPDATE "drivers" d
SET "official_badge_number" = sub."badge_number"
FROM (
  SELECT DISTINCT ON (db."driver_id")
    db."driver_id",
    db."badge_number"
  FROM "driver_badges" db
  WHERE db."badge_number" IS NOT NULL
    AND db."badge_number" NOT LIKE 'CH-REJ-%'
  ORDER BY
    db."driver_id",
    CASE WHEN db."status" = 'ACTIF' THEN 0 ELSE 1 END ASC,
    db."issued_at" ASC,
    db."created_at" ASC
) sub
WHERE d."id" = sub."driver_id"
  AND d."official_badge_number" IS NULL;

-- 3. Allow historical/replacement/re-issued driver_badges rows of the SAME driver to preserve the driver's permanent number,
--    while still enforcing at most one ACTIF badge per badge_number in PostgreSQL.
ALTER TABLE "driver_badges" DROP CONSTRAINT IF EXISTS "driver_badges_badge_number_key";
DROP INDEX IF EXISTS "driver_badges_badge_number_key";
CREATE UNIQUE INDEX IF NOT EXISTS "driver_badges_active_badge_number_key"
  ON "driver_badges"("badge_number")
  WHERE "status" = 'ACTIF';
CREATE UNIQUE INDEX IF NOT EXISTS "driver_badges_one_active_per_driver_key"
  ON "driver_badges"("driver_id")
  WHERE "status" = 'ACTIF';

-- 4. Atomic monthly per-commune sequence counter table
CREATE TABLE IF NOT EXISTS "badge_sequences" (
  "id" TEXT NOT NULL,
  "commune_code" TEXT NOT NULL,
  "year" INTEGER NOT NULL,
  "month" INTEGER NOT NULL,
  "last_sequence" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "badge_sequences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "badge_sequences_commune_code_year_month_key"
  ON "badge_sequences"("commune_code", "year", "month");
