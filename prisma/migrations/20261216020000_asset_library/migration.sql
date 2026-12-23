-- Phase 13 (ADR-122, ADR-124): the asset library (images and maps), links to Codex entries
-- and scenes, and the per-workspace storage limit. Additive only: no existing data changes
-- except the new stored-size column, which is filled in for files already kept.
-- AlterEnum
ALTER TYPE "AssetKind" ADD VALUE 'library_image';

-- AlterTable
ALTER TABLE "Asset" ADD COLUMN     "storedBytes" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Workspace" ADD COLUMN     "storageQuotaBytes" BIGINT NOT NULL DEFAULT 10737418240;

-- CreateTable
CREATE TABLE "LibraryAsset" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID,
    "seriesId" UUID,
    "assetId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "caption" TEXT NOT NULL DEFAULT '',
    "altText" TEXT NOT NULL DEFAULT '',
    "folder" TEXT NOT NULL DEFAULT '',
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isMap" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "archivedAt" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "LibraryAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetLink" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "libraryAssetId" UUID NOT NULL,
    "entryId" UUID,
    "sceneId" UUID,
    "novelId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssetLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LibraryAsset_workspaceId_folder_idx" ON "LibraryAsset"("workspaceId", "folder");

-- CreateIndex
CREATE INDEX "LibraryAsset_novelId_idx" ON "LibraryAsset"("novelId");

-- CreateIndex
CREATE INDEX "LibraryAsset_seriesId_idx" ON "LibraryAsset"("seriesId");

-- CreateIndex
CREATE UNIQUE INDEX "LibraryAsset_id_workspaceId_key" ON "LibraryAsset"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "LibraryAsset_assetId_workspaceId_key" ON "LibraryAsset"("assetId", "workspaceId");

-- CreateIndex
CREATE INDEX "AssetLink_entryId_idx" ON "AssetLink"("entryId");

-- CreateIndex
CREATE INDEX "AssetLink_sceneId_idx" ON "AssetLink"("sceneId");

-- CreateIndex
CREATE UNIQUE INDEX "AssetLink_libraryAssetId_entryId_key" ON "AssetLink"("libraryAssetId", "entryId");

-- CreateIndex
CREATE UNIQUE INDEX "AssetLink_libraryAssetId_sceneId_key" ON "AssetLink"("libraryAssetId", "sceneId");

-- AddForeignKey
ALTER TABLE "LibraryAsset" ADD CONSTRAINT "LibraryAsset_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LibraryAsset" ADD CONSTRAINT "LibraryAsset_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LibraryAsset" ADD CONSTRAINT "LibraryAsset_seriesId_workspaceId_fkey" FOREIGN KEY ("seriesId", "workspaceId") REFERENCES "Series"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LibraryAsset" ADD CONSTRAINT "LibraryAsset_assetId_workspaceId_fkey" FOREIGN KEY ("assetId", "workspaceId") REFERENCES "Asset"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetLink" ADD CONSTRAINT "AssetLink_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetLink" ADD CONSTRAINT "AssetLink_libraryAssetId_workspaceId_fkey" FOREIGN KEY ("libraryAssetId", "workspaceId") REFERENCES "LibraryAsset"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetLink" ADD CONSTRAINT "AssetLink_entryId_workspaceId_fkey" FOREIGN KEY ("entryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssetLink" ADD CONSTRAINT "AssetLink_sceneId_novelId_fkey" FOREIGN KEY ("sceneId", "novelId") REFERENCES "Scene"("id", "novelId") ON DELETE CASCADE ON UPDATE CASCADE;


-- A link points at exactly one thing: a Codex entry, or a scene (with its novel).
ALTER TABLE "AssetLink" ADD CONSTRAINT "AssetLink_one_target_check" CHECK (
  ("entryId" IS NOT NULL AND "sceneId" IS NULL AND "novelId" IS NULL)
  OR ("entryId" IS NULL AND "sceneId" IS NOT NULL AND "novelId" IS NOT NULL)
);

-- Files already stored: the original plus its derived images, as recorded when they were made.
UPDATE "Asset" SET "storedBytes" = "bytes"
  + COALESCE(("variants"->'cover'->>'bytes')::int, 0)
  + COALESCE(("variants"->'thumb'->>'bytes')::int, 0);
