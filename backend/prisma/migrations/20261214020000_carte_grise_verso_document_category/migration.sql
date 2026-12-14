-- Priority 3: Optional reverse side (verso) category for vehicle Carte Grise
-- Preserves existing CARTE_GRISE records as Recto without modifying historical data.
-- Compatible with PostgreSQL 17.11 (Supabase) and PostgreSQL 18.x; strictly additive.

ALTER TYPE "DocumentCategory" ADD VALUE IF NOT EXISTS 'CARTE_GRISE_VERSO';
