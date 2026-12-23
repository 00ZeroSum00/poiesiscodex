-- Phase 12 (ADR-119, FND-019): Codex tags get an optimistic version. Existing tags start at 1.

-- AlterTable
ALTER TABLE "CodexTag" ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

