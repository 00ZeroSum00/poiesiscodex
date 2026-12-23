-- CreateEnum
CREATE TYPE "CodexType" AS ENUM ('character', 'location', 'item', 'lore', 'subplot', 'other');

-- CreateEnum
CREATE TYPE "CodexVisibility" AS ENUM ('always', 'detected', 'manual', 'never');

-- CreateEnum
CREATE TYPE "SnippetVisibility" AS ENUM ('always', 'manual', 'never');

-- CreateEnum
CREATE TYPE "CodexFieldKind" AS ENUM ('text', 'rich_text', 'choice', 'entry_ref');

-- CreateEnum
CREATE TYPE "ProgressionOperation" AS ENUM ('append', 'replace', 'field');

-- CreateEnum
CREATE TYPE "MentionSourceType" AS ENUM ('scene', 'summary', 'snippet', 'entry');

-- CreateEnum
CREATE TYPE "MentionSourceState" AS ENUM ('pending', 'ready', 'failed');

-- CreateEnum
CREATE TYPE "ReferenceProvenance" AS ENUM ('manual', 'extraction', 'ai_accepted');

-- AlterEnum
ALTER TYPE "AssetKind" ADD VALUE 'codex_thumbnail';

-- AlterTable
ALTER TABLE "Novel" ADD COLUMN     "codexRulesVersion" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "Scene" ADD COLUMN     "povEntryId" UUID;

-- AlterTable
ALTER TABLE "Series" ADD COLUMN     "codexRulesVersion" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "CodexEntry" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID,
    "seriesId" UUID,
    "type" "CodexType" NOT NULL,
    "category" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL,
    "description" JSONB NOT NULL,
    "research" JSONB NOT NULL,
    "links" JSONB NOT NULL DEFAULT '[]',
    "color" "LabelColor",
    "thumbnailAssetId" UUID,
    "aiVisibility" "CodexVisibility" NOT NULL DEFAULT 'detected',
    "trackingEnabled" BOOLEAN NOT NULL DEFAULT true,
    "caseSensitive" BOOLEAN NOT NULL DEFAULT false,
    "pluralize" BOOLEAN NOT NULL DEFAULT true,
    "trackIn" "MentionSourceType"[] DEFAULT ARRAY['scene', 'summary', 'snippet', 'entry']::"MentionSourceType"[],
    "searchText" TEXT NOT NULL DEFAULT '',
    "wordCount" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CodexEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodexAlias" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "entryId" UUID NOT NULL,
    "value" TEXT NOT NULL,
    "normalized" TEXT NOT NULL,
    "isExclusion" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodexAlias_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodexTag" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" "LabelColor" NOT NULL DEFAULT 'slate',
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CodexTag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodexEntryTag" (
    "entryId" UUID NOT NULL,
    "tagId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,

    CONSTRAINT "CodexEntryTag_pkey" PRIMARY KEY ("entryId","tagId")
);

-- CreateTable
CREATE TABLE "CodexFieldDefinition" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID,
    "seriesId" UUID,
    "label" TEXT NOT NULL,
    "kind" "CodexFieldKind" NOT NULL,
    "options" JSONB NOT NULL DEFAULT '[]',
    "appliesTo" "CodexType"[] DEFAULT ARRAY[]::"CodexType"[],
    "aiVisible" BOOLEAN NOT NULL DEFAULT true,
    "rank" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CodexFieldDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodexFieldValue" (
    "entryId" UUID NOT NULL,
    "fieldId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CodexFieldValue_pkey" PRIMARY KEY ("entryId","fieldId")
);

-- CreateTable
CREATE TABLE "CodexRelation" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "sourceId" UUID NOT NULL,
    "targetId" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT '',
    "directional" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CodexRelation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SceneReference" (
    "sceneId" UUID NOT NULL,
    "entryId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "provenance" "ReferenceProvenance" NOT NULL DEFAULT 'manual',
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SceneReference_pkey" PRIMARY KEY ("sceneId","entryId")
);

-- CreateTable
CREATE TABLE "CodexProgression" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "entryId" UUID NOT NULL,
    "anchorSceneId" UUID NOT NULL,
    "anchorNovelId" UUID NOT NULL,
    "operation" "ProgressionOperation" NOT NULL,
    "fieldId" UUID,
    "value" JSONB NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "sequence" INTEGER NOT NULL,
    "aiVisible" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CodexProgression_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CodexEntryRevision" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "entryId" UUID NOT NULL,
    "snapshot" JSONB NOT NULL,
    "entryVersion" INTEGER NOT NULL,
    "reason" "RevisionReason" NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CodexEntryRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Snippet" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID,
    "seriesId" UUID,
    "title" TEXT NOT NULL,
    "doc" JSONB NOT NULL,
    "schemaVersion" INTEGER NOT NULL DEFAULT 1,
    "bodyVersion" INTEGER NOT NULL DEFAULT 1,
    "lastClientId" TEXT,
    "lastHash" TEXT,
    "wordCount" INTEGER NOT NULL DEFAULT 0,
    "category" TEXT NOT NULL DEFAULT '',
    "starred" BOOLEAN NOT NULL DEFAULT false,
    "pinned" BOOLEAN NOT NULL DEFAULT false,
    "aiVisibility" "SnippetVisibility" NOT NULL DEFAULT 'manual',
    "searchText" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Snippet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SnippetRevision" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "snippetId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "doc" JSONB NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "bodyVersion" INTEGER NOT NULL,
    "wordCount" INTEGER NOT NULL,
    "reason" "RevisionReason" NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SnippetRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MentionSource" (
    "sourceType" "MentionSourceType" NOT NULL,
    "sourceId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID,
    "seriesId" UUID,
    "indexedVersion" INTEGER,
    "indexedRules" TEXT,
    "state" "MentionSourceState" NOT NULL DEFAULT 'pending',
    "error" TEXT,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MentionSource_pkey" PRIMARY KEY ("sourceType","sourceId")
);

-- CreateTable
CREATE TABLE "Mention" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "sourceType" "MentionSourceType" NOT NULL,
    "sourceId" UUID NOT NULL,
    "sourceVersion" INTEGER NOT NULL,
    "novelId" UUID,
    "seriesId" UUID,
    "sceneId" UUID,
    "entryId" UUID,
    "candidateEntryIds" UUID[],
    "alias" TEXT NOT NULL,
    "start" INTEGER NOT NULL,
    "end" INTEGER NOT NULL,
    "excerpt" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Mention_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CodexEntry_novelId_idx" ON "CodexEntry"("novelId");

-- CreateIndex
CREATE INDEX "CodexEntry_seriesId_idx" ON "CodexEntry"("seriesId");

-- CreateIndex
CREATE UNIQUE INDEX "CodexEntry_id_workspaceId_key" ON "CodexEntry"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "CodexAlias_normalized_idx" ON "CodexAlias"("normalized");

-- CreateIndex
CREATE UNIQUE INDEX "CodexAlias_entryId_normalized_isExclusion_key" ON "CodexAlias"("entryId", "normalized", "isExclusion");

-- CreateIndex
CREATE UNIQUE INDEX "CodexTag_id_workspaceId_key" ON "CodexTag"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "CodexEntryTag_tagId_idx" ON "CodexEntryTag"("tagId");

-- CreateIndex
CREATE INDEX "CodexFieldDefinition_novelId_idx" ON "CodexFieldDefinition"("novelId");

-- CreateIndex
CREATE INDEX "CodexFieldDefinition_seriesId_idx" ON "CodexFieldDefinition"("seriesId");

-- CreateIndex
CREATE UNIQUE INDEX "CodexFieldDefinition_id_workspaceId_key" ON "CodexFieldDefinition"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "CodexFieldValue_fieldId_idx" ON "CodexFieldValue"("fieldId");

-- CreateIndex
CREATE INDEX "CodexRelation_targetId_idx" ON "CodexRelation"("targetId");

-- CreateIndex
CREATE UNIQUE INDEX "CodexRelation_sourceId_targetId_kind_key" ON "CodexRelation"("sourceId", "targetId", "kind");

-- CreateIndex
CREATE INDEX "SceneReference_entryId_idx" ON "SceneReference"("entryId");

-- CreateIndex
CREATE INDEX "SceneReference_novelId_idx" ON "SceneReference"("novelId");

-- CreateIndex
CREATE INDEX "CodexProgression_anchorSceneId_idx" ON "CodexProgression"("anchorSceneId");

-- CreateIndex
CREATE INDEX "CodexProgression_anchorNovelId_idx" ON "CodexProgression"("anchorNovelId");

-- CreateIndex
CREATE UNIQUE INDEX "CodexProgression_entryId_sequence_key" ON "CodexProgression"("entryId", "sequence");

-- CreateIndex
CREATE INDEX "CodexEntryRevision_entryId_createdAt_idx" ON "CodexEntryRevision"("entryId", "createdAt");

-- CreateIndex
CREATE INDEX "Snippet_novelId_idx" ON "Snippet"("novelId");

-- CreateIndex
CREATE INDEX "Snippet_seriesId_idx" ON "Snippet"("seriesId");

-- CreateIndex
CREATE UNIQUE INDEX "Snippet_id_workspaceId_key" ON "Snippet"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "SnippetRevision_snippetId_createdAt_idx" ON "SnippetRevision"("snippetId", "createdAt");

-- CreateIndex
CREATE INDEX "MentionSource_novelId_idx" ON "MentionSource"("novelId");

-- CreateIndex
CREATE INDEX "MentionSource_seriesId_idx" ON "MentionSource"("seriesId");

-- CreateIndex
CREATE INDEX "Mention_entryId_idx" ON "Mention"("entryId");

-- CreateIndex
CREATE INDEX "Mention_sourceType_sourceId_idx" ON "Mention"("sourceType", "sourceId");

-- CreateIndex
CREATE INDEX "Mention_novelId_idx" ON "Mention"("novelId");

-- AddForeignKey
ALTER TABLE "Scene" ADD CONSTRAINT "Scene_povEntryId_workspaceId_fkey" FOREIGN KEY ("povEntryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexEntry" ADD CONSTRAINT "CodexEntry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexEntry" ADD CONSTRAINT "CodexEntry_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexEntry" ADD CONSTRAINT "CodexEntry_seriesId_workspaceId_fkey" FOREIGN KEY ("seriesId", "workspaceId") REFERENCES "Series"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexEntry" ADD CONSTRAINT "CodexEntry_thumbnailAssetId_workspaceId_fkey" FOREIGN KEY ("thumbnailAssetId", "workspaceId") REFERENCES "Asset"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexAlias" ADD CONSTRAINT "CodexAlias_entryId_workspaceId_fkey" FOREIGN KEY ("entryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexTag" ADD CONSTRAINT "CodexTag_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexEntryTag" ADD CONSTRAINT "CodexEntryTag_entryId_workspaceId_fkey" FOREIGN KEY ("entryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexEntryTag" ADD CONSTRAINT "CodexEntryTag_tagId_workspaceId_fkey" FOREIGN KEY ("tagId", "workspaceId") REFERENCES "CodexTag"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexFieldDefinition" ADD CONSTRAINT "CodexFieldDefinition_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexFieldDefinition" ADD CONSTRAINT "CodexFieldDefinition_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexFieldDefinition" ADD CONSTRAINT "CodexFieldDefinition_seriesId_workspaceId_fkey" FOREIGN KEY ("seriesId", "workspaceId") REFERENCES "Series"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexFieldValue" ADD CONSTRAINT "CodexFieldValue_entryId_workspaceId_fkey" FOREIGN KEY ("entryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexFieldValue" ADD CONSTRAINT "CodexFieldValue_fieldId_workspaceId_fkey" FOREIGN KEY ("fieldId", "workspaceId") REFERENCES "CodexFieldDefinition"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexRelation" ADD CONSTRAINT "CodexRelation_sourceId_workspaceId_fkey" FOREIGN KEY ("sourceId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexRelation" ADD CONSTRAINT "CodexRelation_targetId_workspaceId_fkey" FOREIGN KEY ("targetId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SceneReference" ADD CONSTRAINT "SceneReference_sceneId_novelId_fkey" FOREIGN KEY ("sceneId", "novelId") REFERENCES "Scene"("id", "novelId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SceneReference" ADD CONSTRAINT "SceneReference_entryId_workspaceId_fkey" FOREIGN KEY ("entryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexProgression" ADD CONSTRAINT "CodexProgression_entryId_workspaceId_fkey" FOREIGN KEY ("entryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexProgression" ADD CONSTRAINT "CodexProgression_anchorSceneId_anchorNovelId_fkey" FOREIGN KEY ("anchorSceneId", "anchorNovelId") REFERENCES "Scene"("id", "novelId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexProgression" ADD CONSTRAINT "CodexProgression_fieldId_workspaceId_fkey" FOREIGN KEY ("fieldId", "workspaceId") REFERENCES "CodexFieldDefinition"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CodexEntryRevision" ADD CONSTRAINT "CodexEntryRevision_entryId_workspaceId_fkey" FOREIGN KEY ("entryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Snippet" ADD CONSTRAINT "Snippet_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Snippet" ADD CONSTRAINT "Snippet_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Snippet" ADD CONSTRAINT "Snippet_seriesId_workspaceId_fkey" FOREIGN KEY ("seriesId", "workspaceId") REFERENCES "Series"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SnippetRevision" ADD CONSTRAINT "SnippetRevision_snippetId_workspaceId_fkey" FOREIGN KEY ("snippetId", "workspaceId") REFERENCES "Snippet"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Mention" ADD CONSTRAINT "Mention_entryId_workspaceId_fkey" FOREIGN KEY ("entryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written: scope, limits, ordering and immutability (ADR-057…064).
-- ---------------------------------------------------------------------------

-- Exactly one owner scope: a novel or a series (ADR-057).
ALTER TABLE "CodexEntry"
  ADD CONSTRAINT "CodexEntry_scope_check" CHECK (("novelId" IS NULL) <> ("seriesId" IS NULL)),
  ADD CONSTRAINT "CodexEntry_name_check" CHECK (char_length("name") BETWEEN 1 AND 200),
  ADD CONSTRAINT "CodexEntry_category_check" CHECK (char_length("category") <= 80),
  ADD CONSTRAINT "CodexEntry_version_check" CHECK ("version" >= 1),
  ADD CONSTRAINT "CodexEntry_wordCount_check" CHECK ("wordCount" >= 0),
  ADD CONSTRAINT "CodexEntry_description_check" CHECK (jsonb_typeof("description") = 'object' AND octet_length("description"::text) <= 1048576),
  ADD CONSTRAINT "CodexEntry_research_check" CHECK (jsonb_typeof("research") = 'object' AND octet_length("research"::text) <= 1048576),
  ADD CONSTRAINT "CodexEntry_links_check" CHECK (jsonb_typeof("links") = 'array' AND octet_length("links"::text) <= 65536);

ALTER TABLE "CodexFieldDefinition"
  ADD CONSTRAINT "CodexFieldDefinition_scope_check" CHECK (("novelId" IS NULL) <> ("seriesId" IS NULL)),
  ADD CONSTRAINT "CodexFieldDefinition_label_check" CHECK (char_length("label") BETWEEN 1 AND 80),
  ADD CONSTRAINT "CodexFieldDefinition_options_check" CHECK (jsonb_typeof("options") = 'array' AND octet_length("options"::text) <= 65536),
  ADD CONSTRAINT "CodexFieldDefinition_version_check" CHECK ("version" >= 1);
ALTER TABLE "CodexFieldDefinition" ALTER COLUMN "rank" TYPE TEXT COLLATE "C";

ALTER TABLE "CodexFieldValue"
  ADD CONSTRAINT "CodexFieldValue_value_check" CHECK (octet_length("value"::text) <= 1048576);

ALTER TABLE "CodexAlias"
  ADD CONSTRAINT "CodexAlias_value_check" CHECK (char_length("value") BETWEEN 1 AND 120),
  ADD CONSTRAINT "CodexAlias_normalized_check" CHECK (char_length("normalized") BETWEEN 1 AND 240);

ALTER TABLE "CodexTag"
  ADD CONSTRAINT "CodexTag_name_check" CHECK (char_length("name") BETWEEN 1 AND 40);
-- Tag names are unique per workspace, ignoring case.
CREATE UNIQUE INDEX "CodexTag_workspace_name_key" ON "CodexTag" ("workspaceId", lower("name"));

ALTER TABLE "CodexRelation"
  ADD CONSTRAINT "CodexRelation_not_self_check" CHECK ("sourceId" <> "targetId"),
  ADD CONSTRAINT "CodexRelation_kind_check" CHECK (char_length("kind") <= 80),
  ADD CONSTRAINT "CodexRelation_notes_check" CHECK (char_length("notes") <= 2000),
  ADD CONSTRAINT "CodexRelation_version_check" CHECK ("version" >= 1);

ALTER TABLE "CodexProgression"
  ADD CONSTRAINT "CodexProgression_field_check" CHECK (("operation" = 'field') = ("fieldId" IS NOT NULL)),
  ADD CONSTRAINT "CodexProgression_sequence_check" CHECK ("sequence" >= 1),
  ADD CONSTRAINT "CodexProgression_note_check" CHECK (char_length("note") <= 500),
  ADD CONSTRAINT "CodexProgression_value_check" CHECK (octet_length("value"::text) <= 1048576),
  ADD CONSTRAINT "CodexProgression_version_check" CHECK ("version" >= 1);

ALTER TABLE "CodexEntryRevision"
  ADD CONSTRAINT "CodexEntryRevision_entryVersion_check" CHECK ("entryVersion" >= 1),
  ADD CONSTRAINT "CodexEntryRevision_label_check" CHECK (char_length("label") <= 120),
  ADD CONSTRAINT "CodexEntryRevision_snapshot_check" CHECK (jsonb_typeof("snapshot") = 'object' AND octet_length("snapshot"::text) <= 4194304);

ALTER TABLE "Snippet"
  ADD CONSTRAINT "Snippet_scope_check" CHECK (("novelId" IS NULL) <> ("seriesId" IS NULL)),
  ADD CONSTRAINT "Snippet_title_check" CHECK (char_length("title") BETWEEN 1 AND 200),
  ADD CONSTRAINT "Snippet_category_check" CHECK (char_length("category") <= 60),
  ADD CONSTRAINT "Snippet_version_check" CHECK ("version" >= 1 AND "bodyVersion" >= 1 AND "schemaVersion" >= 1),
  ADD CONSTRAINT "Snippet_wordCount_check" CHECK ("wordCount" >= 0),
  ADD CONSTRAINT "Snippet_doc_check" CHECK (jsonb_typeof("doc") = 'object' AND octet_length("doc"::text) <= 2097152),
  ADD CONSTRAINT "Snippet_lastClientId_check" CHECK ("lastClientId" IS NULL OR char_length("lastClientId") <= 64),
  ADD CONSTRAINT "Snippet_lastHash_check" CHECK ("lastHash" IS NULL OR "lastHash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "SnippetRevision"
  ADD CONSTRAINT "SnippetRevision_versions_check" CHECK ("bodyVersion" >= 0 AND "schemaVersion" >= 1 AND "wordCount" >= 0),
  ADD CONSTRAINT "SnippetRevision_label_check" CHECK (char_length("label") <= 120),
  ADD CONSTRAINT "SnippetRevision_doc_check" CHECK (jsonb_typeof("doc") = 'object' AND octet_length("doc"::text) <= 2097152);

ALTER TABLE "MentionSource"
  ADD CONSTRAINT "MentionSource_scope_check" CHECK (("novelId" IS NULL) <> ("seriesId" IS NULL)),
  ADD CONSTRAINT "MentionSource_error_check" CHECK ("error" IS NULL OR char_length("error") <= 300);

ALTER TABLE "Mention"
  ADD CONSTRAINT "Mention_range_check" CHECK ("start" >= 0 AND "end" > "start"),
  ADD CONSTRAINT "Mention_target_check" CHECK ("entryId" IS NOT NULL OR cardinality("candidateEntryIds") >= 2),
  ADD CONSTRAINT "Mention_excerpt_check" CHECK (char_length("excerpt") <= 400 AND char_length("alias") <= 240);

ALTER TABLE "Novel" ADD CONSTRAINT "Novel_codexRulesVersion_check" CHECK ("codexRulesVersion" >= 0);
ALTER TABLE "Series" ADD CONSTRAINT "Series_codexRulesVersion_check" CHECK ("codexRulesVersion" >= 0);

-- Search: trigram index over the lower-case search text (pg_trgm is enabled in "library").
CREATE INDEX "CodexEntry_search_trgm_idx" ON "CodexEntry" USING gin ("searchText" gin_trgm_ops);
CREATE INDEX "Snippet_search_trgm_idx" ON "Snippet" USING gin ("searchText" gin_trgm_ops);

-- History is never rewritten (rows go only when their novel or series is purged).
CREATE TRIGGER "CodexEntryRevision_immutable"
  BEFORE UPDATE ON "CodexEntryRevision"
  FOR EACH ROW EXECUTE FUNCTION poiesis_reject_update();
CREATE TRIGGER "SnippetRevision_immutable"
  BEFORE UPDATE ON "SnippetRevision"
  FOR EACH ROW EXECUTE FUNCTION poiesis_reject_update();
