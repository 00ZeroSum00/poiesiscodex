-- CreateEnum
CREATE TYPE "RevisionReason" AS ENUM ('checkpoint', 'periodic', 'before_restore', 'before_split', 'before_destructive', 'quarantine');

-- CreateTable
CREATE TABLE "SceneContent" (
    "sceneId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "doc" JSONB NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "version" INTEGER NOT NULL DEFAULT 1,
    "wordCount" INTEGER NOT NULL DEFAULT 0,
    "lastClientId" TEXT,
    "lastHash" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SceneContent_pkey" PRIMARY KEY ("sceneId")
);

-- CreateTable
CREATE TABLE "SceneRevision" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "sceneId" UUID NOT NULL,
    "doc" JSONB NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "contentVersion" INTEGER NOT NULL,
    "wordCount" INTEGER NOT NULL,
    "reason" "RevisionReason" NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SceneRevision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SceneContent_novelId_idx" ON "SceneContent"("novelId");

-- CreateIndex
CREATE UNIQUE INDEX "SceneContent_sceneId_novelId_key" ON "SceneContent"("sceneId", "novelId");

-- CreateIndex
CREATE INDEX "SceneRevision_sceneId_createdAt_idx" ON "SceneRevision"("sceneId", "createdAt");

-- CreateIndex
CREATE INDEX "SceneRevision_novelId_idx" ON "SceneRevision"("novelId");

-- AddForeignKey
ALTER TABLE "SceneContent" ADD CONSTRAINT "SceneContent_sceneId_novelId_fkey" FOREIGN KEY ("sceneId", "novelId") REFERENCES "Scene"("id", "novelId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SceneContent" ADD CONSTRAINT "SceneContent_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SceneRevision" ADD CONSTRAINT "SceneRevision_sceneId_novelId_fkey" FOREIGN KEY ("sceneId", "novelId") REFERENCES "Scene"("id", "novelId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SceneRevision" ADD CONSTRAINT "SceneRevision_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written (ADR-050, ADR-051) ---------------------------------------------------------

-- Sane values; documents are bounded (the API limits request bodies to 1 MB).
ALTER TABLE "SceneContent"
  ADD CONSTRAINT "SceneContent_version_check" CHECK ("version" >= 1),
  ADD CONSTRAINT "SceneContent_schemaVersion_check" CHECK ("schemaVersion" >= 1),
  ADD CONSTRAINT "SceneContent_wordCount_check" CHECK ("wordCount" >= 0),
  ADD CONSTRAINT "SceneContent_doc_check" CHECK (jsonb_typeof("doc") = 'object' AND octet_length("doc"::text) <= 2097152),
  ADD CONSTRAINT "SceneContent_lastClientId_check" CHECK ("lastClientId" IS NULL OR char_length("lastClientId") <= 64),
  ADD CONSTRAINT "SceneContent_lastHash_check" CHECK ("lastHash" IS NULL OR "lastHash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "SceneRevision"
  ADD CONSTRAINT "SceneRevision_contentVersion_check" CHECK ("contentVersion" >= 0),
  ADD CONSTRAINT "SceneRevision_schemaVersion_check" CHECK ("schemaVersion" >= 1),
  ADD CONSTRAINT "SceneRevision_wordCount_check" CHECK ("wordCount" >= 0),
  ADD CONSTRAINT "SceneRevision_label_check" CHECK (char_length("label") <= 120),
  ADD CONSTRAINT "SceneRevision_doc_check" CHECK (jsonb_typeof("doc") = 'object' AND octet_length("doc"::text) <= 2097152);

-- Revisions are history: never rewritten. (Rows go only when a novel is purged.)
CREATE TRIGGER "SceneRevision_immutable"
  BEFORE UPDATE ON "SceneRevision"
  FOR EACH ROW EXECUTE FUNCTION poiesis_reject_update();
