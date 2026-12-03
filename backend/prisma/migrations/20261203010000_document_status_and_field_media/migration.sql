-- Strictly additive & non-destructive migration for:
-- 1) Independent DocumentStatus (VALIDE / NON_VALIDE / PAS_DISPONIBLE) with optional photo for NON_VALIDE / PAS_DISPONIBLE
-- 2) Field inspection & mission report persistent photo attachments on inspection_documents

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'DocumentStatus') THEN
    CREATE TYPE "DocumentStatus" AS ENUM ('VALIDE', 'NON_VALIDE', 'PAS_DISPONIBLE');
  END IF;
END $$;

ALTER TABLE "documents"
  ADD COLUMN IF NOT EXISTS "status" "DocumentStatus" NOT NULL DEFAULT 'VALIDE',
  ADD COLUMN IF NOT EXISTS "status_note" TEXT,
  ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "documents"
  ALTER COLUMN "file_name" DROP NOT NULL,
  ALTER COLUMN "original_name" DROP NOT NULL,
  ALTER COLUMN "mime_type" DROP NOT NULL,
  ALTER COLUMN "file_size_bytes" DROP NOT NULL,
  ALTER COLUMN "storage_path" DROP NOT NULL,
  ALTER COLUMN "file_hash_sha256" DROP NOT NULL;

CREATE INDEX IF NOT EXISTS "documents_status_idx" ON "documents"("status");

ALTER TABLE "inspection_documents"
  ALTER COLUMN "inspection_id" DROP NOT NULL,
  ALTER COLUMN "file_url" DROP NOT NULL,
  ALTER COLUMN "mime_type" SET DEFAULT 'image/jpeg';

ALTER TABLE "inspection_documents"
  ADD COLUMN IF NOT EXISTS "mission_report_id" TEXT,
  ADD COLUMN IF NOT EXISTS "storage_path" TEXT,
  ADD COLUMN IF NOT EXISTS "original_name" TEXT,
  ADD COLUMN IF NOT EXISTS "file_size_bytes" INTEGER,
  ADD COLUMN IF NOT EXISTS "uploaded_by_user_id" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'inspection_documents_mission_report_id_fkey'
  ) THEN
    ALTER TABLE "inspection_documents"
      ADD CONSTRAINT "inspection_documents_mission_report_id_fkey"
      FOREIGN KEY ("mission_report_id") REFERENCES "mission_reports"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "inspection_documents_mission_report_id_idx"
  ON "inspection_documents"("mission_report_id");
