-- CreateEnum
CREATE TYPE "NovelStatus" AS ENUM ('idea', 'planning', 'drafting', 'revising', 'finished', 'on_hold');

-- CreateEnum
CREATE TYPE "NarrativePov" AS ENUM ('first', 'second', 'third_limited', 'third_omniscient', 'multiple');

-- CreateEnum
CREATE TYPE "NarrativeTense" AS ENUM ('past', 'present', 'mixed');

-- CreateEnum
CREATE TYPE "AssetKind" AS ENUM ('cover');

-- CreateEnum
CREATE TYPE "AssetStatus" AS ENUM ('staged', 'ready', 'orphaned');

-- AlterTable
ALTER TABLE "UserPreference" ADD COLUMN     "layout" JSONB NOT NULL DEFAULT '{}';

-- CreateTable
CREATE TABLE "Series" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "coverAssetId" UUID,
    "libraryRank" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Series_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Novel" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "seriesId" UUID,
    "seriesRank" TEXT,
    "title" TEXT NOT NULL,
    "subtitle" TEXT NOT NULL DEFAULT '',
    "authorName" TEXT NOT NULL DEFAULT '',
    "penName" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "coverAssetId" UUID,
    "status" "NovelStatus" NOT NULL DEFAULT 'planning',
    "defaultPov" "NarrativePov",
    "defaultTense" "NarrativeTense",
    "language" TEXT NOT NULL DEFAULT 'en',
    "libraryRank" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Novel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Asset" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "kind" "AssetKind" NOT NULL,
    "status" "AssetStatus" NOT NULL DEFAULT 'staged',
    "storageKey" UUID NOT NULL,
    "originalName" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "altText" TEXT NOT NULL DEFAULT '',
    "crop" JSONB,
    "variants" JSONB NOT NULL DEFAULT '{}',
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "orphanedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Asset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyRecord" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "route" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" INTEGER NOT NULL,
    "body" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IdempotencyRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Series_id_workspaceId_key" ON "Series"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Series_workspaceId_libraryRank_key" ON "Series"("workspaceId", "libraryRank");

-- CreateIndex
CREATE INDEX "Novel_seriesId_idx" ON "Novel"("seriesId");

-- CreateIndex
CREATE UNIQUE INDEX "Novel_id_workspaceId_key" ON "Novel"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "Novel_workspaceId_libraryRank_key" ON "Novel"("workspaceId", "libraryRank");

-- CreateIndex
CREATE UNIQUE INDEX "Novel_seriesId_seriesRank_key" ON "Novel"("seriesId", "seriesRank");

-- CreateIndex
CREATE UNIQUE INDEX "Asset_storageKey_key" ON "Asset"("storageKey");

-- CreateIndex
CREATE INDEX "Asset_status_orphanedAt_idx" ON "Asset"("status", "orphanedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Asset_id_workspaceId_key" ON "Asset"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "IdempotencyRecord_createdAt_idx" ON "IdempotencyRecord"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyRecord_userId_key_key" ON "IdempotencyRecord"("userId", "key");

-- AddForeignKey
ALTER TABLE "Series" ADD CONSTRAINT "Series_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Series" ADD CONSTRAINT "Series_coverAssetId_workspaceId_fkey" FOREIGN KEY ("coverAssetId", "workspaceId") REFERENCES "Asset"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Novel" ADD CONSTRAINT "Novel_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Novel" ADD CONSTRAINT "Novel_seriesId_workspaceId_fkey" FOREIGN KEY ("seriesId", "workspaceId") REFERENCES "Series"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Novel" ADD CONSTRAINT "Novel_coverAssetId_workspaceId_fkey" FOREIGN KEY ("coverAssetId", "workspaceId") REFERENCES "Asset"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written additions (Prisma cannot express these).
-- ---------------------------------------------------------------------------

-- Rank keys are fractional-index strings compared byte-wise, independent of the database
-- locale (ADR-009). Unique indexes above are rebuilt with the new collation automatically.
ALTER TABLE "Series" ALTER COLUMN "libraryRank" TYPE TEXT COLLATE "C";
ALTER TABLE "Novel" ALTER COLUMN "libraryRank" TYPE TEXT COLLATE "C";
ALTER TABLE "Novel" ALTER COLUMN "seriesRank" TYPE TEXT COLLATE "C";

-- Ranks are non-empty printable ASCII (fractional-indexing base-62 digits).
ALTER TABLE "Series" ADD CONSTRAINT "Series_libraryRank_format" CHECK ("libraryRank" ~ '^[0-9A-Za-z]{1,64}$');
ALTER TABLE "Novel" ADD CONSTRAINT "Novel_libraryRank_format" CHECK ("libraryRank" ~ '^[0-9A-Za-z]{1,64}$');
ALTER TABLE "Novel" ADD CONSTRAINT "Novel_seriesRank_format" CHECK ("seriesRank" IS NULL OR "seriesRank" ~ '^[0-9A-Za-z]{1,64}$');

-- A novel is in a series exactly when it has a position in it.
ALTER TABLE "Novel" ADD CONSTRAINT "Novel_series_membership" CHECK (("seriesId" IS NULL) = ("seriesRank" IS NULL));

-- Text limits (the API validates the same limits; this is the backstop).
ALTER TABLE "Series" ADD CONSTRAINT "Series_title_valid" CHECK (length(btrim("title")) BETWEEN 1 AND 200);
ALTER TABLE "Series" ADD CONSTRAINT "Series_description_length" CHECK (length("description") <= 5000);
ALTER TABLE "Novel" ADD CONSTRAINT "Novel_title_valid" CHECK (length(btrim("title")) BETWEEN 1 AND 200);
ALTER TABLE "Novel" ADD CONSTRAINT "Novel_text_lengths" CHECK (
  length("subtitle") <= 200 AND length("authorName") <= 200 AND length("penName") <= 200
  AND length("description") <= 5000
);
ALTER TABLE "Novel" ADD CONSTRAINT "Novel_language_tag" CHECK ("language" ~ '^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$');

ALTER TABLE "Series" ADD CONSTRAINT "Series_version_positive" CHECK ("version" >= 1);
ALTER TABLE "Novel" ADD CONSTRAINT "Novel_version_positive" CHECK ("version" >= 1);

-- Assets: sane sizes and a lowercase hex SHA-256.
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_sizes_positive" CHECK ("bytes" > 0 AND "width" > 0 AND "height" > 0);
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_sha256_format" CHECK ("sha256" ~ '^[0-9a-f]{64}$');
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_variants_is_object" CHECK (jsonb_typeof("variants") = 'object');
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_orphaned_has_time" CHECK (("status" = 'orphaned') = ("orphanedAt" IS NOT NULL));
ALTER TABLE "Asset" ADD CONSTRAINT "Asset_text_lengths" CHECK (length("originalName") <= 255 AND length("altText") <= 500);

ALTER TABLE "UserPreference" ADD CONSTRAINT "UserPreference_layout_is_object" CHECK (jsonb_typeof("layout") = 'object');

-- Library listing: active items per workspace in manual order.
CREATE INDEX "Novel_workspace_active_rank_idx" ON "Novel" ("workspaceId", "libraryRank") WHERE "deletedAt" IS NULL;
CREATE INDEX "Series_workspace_active_rank_idx" ON "Series" ("workspaceId", "libraryRank") WHERE "deletedAt" IS NULL;
-- Title search (case-insensitive substring) uses pg_trgm, installed in the baseline.
CREATE INDEX "Novel_title_trgm_idx" ON "Novel" USING gin (lower("title") gin_trgm_ops);
