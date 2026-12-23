-- Phase 13 (ADR-123, ADR-125): the research library. Documents keep the uploaded file as an
-- asset of kind research_source; their text is extracted by the job worker into passages
-- for keyword search; links list a document with Codex entries and scenes. Additive only.

-- CreateEnum
CREATE TYPE "ResearchStatus" AS ENUM ('pending', 'ready', 'no_text', 'failed');

-- CreateEnum
CREATE TYPE "ResearchAiUse" AS ENUM ('never', 'when_chosen');

-- AlterEnum
ALTER TYPE "AssetKind" ADD VALUE 'research_source';

-- CreateTable
CREATE TABLE "ResearchDocument" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID,
    "seriesId" UUID,
    "assetId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "author" TEXT NOT NULL DEFAULT '',
    "publisher" TEXT NOT NULL DEFAULT '',
    "year" TEXT NOT NULL DEFAULT '',
    "url" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "format" TEXT NOT NULL,
    "status" "ResearchStatus" NOT NULL DEFAULT 'pending',
    "statusMessage" TEXT NOT NULL DEFAULT '',
    "pageCount" INTEGER,
    "charCount" INTEGER NOT NULL DEFAULT 0,
    "passageCount" INTEGER NOT NULL DEFAULT 0,
    "aiUse" "ResearchAiUse" NOT NULL DEFAULT 'never',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "extractedAt" TIMESTAMPTZ(3),
    "archivedAt" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ResearchDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchPassage" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "page" INTEGER,
    "section" TEXT NOT NULL DEFAULT '',
    "text" TEXT NOT NULL,
    "searchText" TEXT NOT NULL,

    CONSTRAINT "ResearchPassage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResearchLink" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "entryId" UUID,
    "sceneId" UUID,
    "novelId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResearchLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ResearchDocument_workspaceId_title_idx" ON "ResearchDocument"("workspaceId", "title");

-- CreateIndex
CREATE INDEX "ResearchDocument_novelId_idx" ON "ResearchDocument"("novelId");

-- CreateIndex
CREATE INDEX "ResearchDocument_seriesId_idx" ON "ResearchDocument"("seriesId");

-- CreateIndex
CREATE UNIQUE INDEX "ResearchDocument_id_workspaceId_key" ON "ResearchDocument"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ResearchDocument_assetId_workspaceId_key" ON "ResearchDocument"("assetId", "workspaceId");

-- CreateIndex
CREATE INDEX "ResearchPassage_workspaceId_idx" ON "ResearchPassage"("workspaceId");

-- CreateIndex
CREATE INDEX "ResearchPassage_searchText_trgm_idx" ON "ResearchPassage" USING GIN ("searchText" gin_trgm_ops);

-- CreateIndex
CREATE UNIQUE INDEX "ResearchPassage_documentId_ordinal_key" ON "ResearchPassage"("documentId", "ordinal");

-- CreateIndex
CREATE INDEX "ResearchLink_entryId_idx" ON "ResearchLink"("entryId");

-- CreateIndex
CREATE INDEX "ResearchLink_sceneId_idx" ON "ResearchLink"("sceneId");

-- CreateIndex
CREATE UNIQUE INDEX "ResearchLink_documentId_entryId_key" ON "ResearchLink"("documentId", "entryId");

-- CreateIndex
CREATE UNIQUE INDEX "ResearchLink_documentId_sceneId_key" ON "ResearchLink"("documentId", "sceneId");

-- AddForeignKey
ALTER TABLE "ResearchDocument" ADD CONSTRAINT "ResearchDocument_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchDocument" ADD CONSTRAINT "ResearchDocument_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchDocument" ADD CONSTRAINT "ResearchDocument_seriesId_workspaceId_fkey" FOREIGN KEY ("seriesId", "workspaceId") REFERENCES "Series"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchDocument" ADD CONSTRAINT "ResearchDocument_assetId_workspaceId_fkey" FOREIGN KEY ("assetId", "workspaceId") REFERENCES "Asset"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchPassage" ADD CONSTRAINT "ResearchPassage_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchPassage" ADD CONSTRAINT "ResearchPassage_documentId_workspaceId_fkey" FOREIGN KEY ("documentId", "workspaceId") REFERENCES "ResearchDocument"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchLink" ADD CONSTRAINT "ResearchLink_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchLink" ADD CONSTRAINT "ResearchLink_documentId_workspaceId_fkey" FOREIGN KEY ("documentId", "workspaceId") REFERENCES "ResearchDocument"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchLink" ADD CONSTRAINT "ResearchLink_entryId_workspaceId_fkey" FOREIGN KEY ("entryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResearchLink" ADD CONSTRAINT "ResearchLink_sceneId_novelId_fkey" FOREIGN KEY ("sceneId", "novelId") REFERENCES "Scene"("id", "novelId") ON DELETE CASCADE ON UPDATE CASCADE;

-- A link points at exactly one thing: a Codex entry, or a scene (with its novel).
ALTER TABLE "ResearchLink" ADD CONSTRAINT "ResearchLink_one_target_check" CHECK (
  ("entryId" IS NOT NULL AND "sceneId" IS NULL AND "novelId" IS NULL)
  OR ("entryId" IS NULL AND "sceneId" IS NOT NULL AND "novelId" IS NOT NULL)
);

ALTER TABLE "ResearchDocument" ADD CONSTRAINT "ResearchDocument_counts_check" CHECK (
  "charCount" >= 0 AND "passageCount" >= 0 AND ("pageCount" IS NULL OR "pageCount" >= 0)
);

-- Research files, like import originals, are kept as uploaded and have no pixel size.
ALTER TABLE "Asset" DROP CONSTRAINT "Asset_sizes_positive";
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_sizes_positive" CHECK (
  "bytes" > 0 AND (
    ("kind"::text IN ('import_source', 'research_source') AND "width" = 0 AND "height" = 0)
    OR ("kind"::text NOT IN ('import_source', 'research_source') AND "width" > 0 AND "height" > 0)
  )
);
