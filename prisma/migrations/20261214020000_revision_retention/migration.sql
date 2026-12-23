-- Phase 11 (ADR-111): optional revision retention. Null keeps every revision (the default).
ALTER TABLE "Workspace" ADD COLUMN "revisionRetentionDays" INTEGER;

ALTER TABLE "Workspace" ADD CONSTRAINT "Workspace_revision_retention_choice"
  CHECK ("revisionRetentionDays" IS NULL OR "revisionRetentionDays" IN (30, 90, 365));
