-- Phase 11: import history (ADR-109). New enum values are not used in this migration.
-- CreateEnum
CREATE TYPE "ImportFormat" AS ENUM ('docx', 'html', 'markdown', 'text');

-- AlterEnum
ALTER TYPE "AssetKind" ADD VALUE 'import_source';

-- AlterEnum
ALTER TYPE "RevisionReason" ADD VALUE 'imported';

-- CreateTable
CREATE TABLE "ImportRecord" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "assetId" UUID NOT NULL,
    "format" "ImportFormat" NOT NULL,
    "fileName" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "counts" JSONB NOT NULL,
    "mapping" JSONB NOT NULL,
    "report" JSONB NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImportRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ImportRecord_assetId_key" ON "ImportRecord"("assetId");

-- CreateIndex
CREATE INDEX "ImportRecord_novelId_createdAt_idx" ON "ImportRecord"("novelId", "createdAt");

-- AddForeignKey
ALTER TABLE "ImportRecord" ADD CONSTRAINT "ImportRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportRecord" ADD CONSTRAINT "ImportRecord_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportRecord" ADD CONSTRAINT "ImportRecord_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "Asset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Checks (not expressible in the Prisma schema).
ALTER TABLE "ImportRecord" ADD CONSTRAINT "ImportRecord_bytes_check" CHECK ("bytes" > 0);
ALTER TABLE "ImportRecord" ADD CONSTRAINT "ImportRecord_fileName_check" CHECK (char_length("fileName") BETWEEN 1 AND 255);
ALTER TABLE "ImportRecord" ADD CONSTRAINT "ImportRecord_sha256_check" CHECK ("sha256" ~ '^[0-9a-f]{64}$');

-- Import originals are files, not images: no width or height (compared as text because the
-- new enum value cannot be used in the transaction that adds it).
ALTER TABLE "Asset" DROP CONSTRAINT "Asset_sizes_positive";
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_sizes_positive" CHECK (
  "bytes" > 0 AND (
    ("kind"::text = 'import_source' AND "width" = 0 AND "height" = 0)
    OR ("kind"::text <> 'import_source' AND "width" > 0 AND "height" > 0)
  )
);
