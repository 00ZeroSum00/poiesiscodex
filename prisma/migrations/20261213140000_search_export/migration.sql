-- Phase 6 (ADR-073, LIB-014): prose search text and per-novel export defaults.

-- Export dialog defaults; empty means the built-in defaults.
ALTER TABLE "Novel" ADD COLUMN "exportDefaults" JSONB NOT NULL DEFAULT '{}';

-- Lower-cased plain prose for search. NULL until filled: the app writes it on every save
-- and the maintenance job fills existing rows (it needs the app's text extraction).
ALTER TABLE "SceneContent" ADD COLUMN "searchText" TEXT;

-- Substring search (ILIKE '%…%') uses trigram indexes (pg_trgm is installed by the baseline).
CREATE INDEX "SceneContent_searchText_trgm_idx" ON "SceneContent" USING GIN ("searchText" gin_trgm_ops);
CREATE INDEX "CodexEntry_searchText_trgm_idx" ON "CodexEntry" USING GIN ("searchText" gin_trgm_ops);
CREATE INDEX "Snippet_searchText_trgm_idx" ON "Snippet" USING GIN ("searchText" gin_trgm_ops);
