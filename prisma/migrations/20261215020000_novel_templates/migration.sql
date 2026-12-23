-- Phase 12 (ADR-117): novel templates carry an optional setup. Adds a nullable column.

-- AlterTable
ALTER TABLE "OutlineTemplate" ADD COLUMN     "setup" JSONB;

