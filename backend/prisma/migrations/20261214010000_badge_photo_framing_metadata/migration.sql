-- Priority 2: Non-destructive normalized portrait framing metadata for CR80 Badges & PDFs
-- Compatible with PostgreSQL 17.11 (Supabase) and PostgreSQL 18.x; strictly additive.

ALTER TABLE "drivers"
  ADD COLUMN IF NOT EXISTS "badge_photo_zoom" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  ADD COLUMN IF NOT EXISTS "badge_photo_offset_x" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  ADD COLUMN IF NOT EXISTS "badge_photo_offset_y" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  ADD COLUMN IF NOT EXISTS "badge_photo_crop_updated_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "badge_photo_crop_updated_by_user_id" TEXT;

ALTER TABLE "driver_badges"
  ADD COLUMN IF NOT EXISTS "photo_zoom" DOUBLE PRECISION NOT NULL DEFAULT 1.0,
  ADD COLUMN IF NOT EXISTS "photo_offset_x" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  ADD COLUMN IF NOT EXISTS "photo_offset_y" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
  ADD COLUMN IF NOT EXISTS "photo_crop_updated_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "photo_crop_updated_by_user_id" TEXT;
