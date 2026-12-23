-- CreateEnum
CREATE TYPE "SceneStatus" AS ENUM ('planned', 'drafted', 'revised', 'final');

-- CreateEnum
CREATE TYPE "LabelColor" AS ENUM ('slate', 'red', 'amber', 'green', 'teal', 'blue', 'violet', 'pink');

-- CreateTable
CREATE TABLE "Act" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "rank" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Act_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Chapter" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "actId" UUID NOT NULL,
    "rank" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "subtitle" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Chapter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Scene" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "chapterId" UUID NOT NULL,
    "rank" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT '',
    "subtitle" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "status" "SceneStatus" NOT NULL DEFAULT 'planned',
    "povCharacter" TEXT NOT NULL DEFAULT '',
    "aiExcluded" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Scene_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SceneLabel" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" "LabelColor" NOT NULL DEFAULT 'slate',
    "rank" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SceneLabel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SceneLabelLink" (
    "sceneId" UUID NOT NULL,
    "labelId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SceneLabelLink_pkey" PRIMARY KEY ("sceneId","labelId")
);

-- CreateTable
CREATE TABLE "OutlineTemplate" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "body" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "OutlineTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Act_id_novelId_key" ON "Act"("id", "novelId");

-- CreateIndex
CREATE UNIQUE INDEX "Act_novelId_rank_key" ON "Act"("novelId", "rank");

-- CreateIndex
CREATE INDEX "Chapter_novelId_idx" ON "Chapter"("novelId");

-- CreateIndex
CREATE UNIQUE INDEX "Chapter_id_novelId_key" ON "Chapter"("id", "novelId");

-- CreateIndex
CREATE UNIQUE INDEX "Chapter_actId_rank_key" ON "Chapter"("actId", "rank");

-- CreateIndex
CREATE INDEX "Scene_novelId_idx" ON "Scene"("novelId");

-- CreateIndex
CREATE UNIQUE INDEX "Scene_id_novelId_key" ON "Scene"("id", "novelId");

-- CreateIndex
CREATE UNIQUE INDEX "Scene_chapterId_rank_key" ON "Scene"("chapterId", "rank");

-- CreateIndex
CREATE UNIQUE INDEX "SceneLabel_id_novelId_key" ON "SceneLabel"("id", "novelId");

-- CreateIndex
CREATE UNIQUE INDEX "SceneLabel_novelId_rank_key" ON "SceneLabel"("novelId", "rank");

-- CreateIndex
CREATE INDEX "SceneLabelLink_labelId_idx" ON "SceneLabelLink"("labelId");

-- CreateIndex
CREATE INDEX "OutlineTemplate_workspaceId_idx" ON "OutlineTemplate"("workspaceId");

-- AddForeignKey
ALTER TABLE "Act" ADD CONSTRAINT "Act_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Act" ADD CONSTRAINT "Act_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Chapter" ADD CONSTRAINT "Chapter_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Chapter" ADD CONSTRAINT "Chapter_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Chapter" ADD CONSTRAINT "Chapter_actId_novelId_fkey" FOREIGN KEY ("actId", "novelId") REFERENCES "Act"("id", "novelId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Scene" ADD CONSTRAINT "Scene_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Scene" ADD CONSTRAINT "Scene_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Scene" ADD CONSTRAINT "Scene_chapterId_novelId_fkey" FOREIGN KEY ("chapterId", "novelId") REFERENCES "Chapter"("id", "novelId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SceneLabel" ADD CONSTRAINT "SceneLabel_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SceneLabel" ADD CONSTRAINT "SceneLabel_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SceneLabelLink" ADD CONSTRAINT "SceneLabelLink_sceneId_novelId_fkey" FOREIGN KEY ("sceneId", "novelId") REFERENCES "Scene"("id", "novelId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SceneLabelLink" ADD CONSTRAINT "SceneLabelLink_labelId_novelId_fkey" FOREIGN KEY ("labelId", "novelId") REFERENCES "SceneLabel"("id", "novelId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OutlineTemplate" ADD CONSTRAINT "OutlineTemplate_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written additions (Prisma cannot express these).
-- ---------------------------------------------------------------------------

-- Byte-wise rank comparison (ADR-009); unique indexes are rebuilt with the new collation.
ALTER TABLE "Act" ALTER COLUMN "rank" TYPE TEXT COLLATE "C";
ALTER TABLE "Chapter" ALTER COLUMN "rank" TYPE TEXT COLLATE "C";
ALTER TABLE "Scene" ALTER COLUMN "rank" TYPE TEXT COLLATE "C";
ALTER TABLE "SceneLabel" ALTER COLUMN "rank" TYPE TEXT COLLATE "C";

ALTER TABLE "Act" ADD CONSTRAINT "Act_rank_format" CHECK ("rank" ~ '^[0-9A-Za-z]{1,64}$');
ALTER TABLE "Chapter" ADD CONSTRAINT "Chapter_rank_format" CHECK ("rank" ~ '^[0-9A-Za-z]{1,64}$');
ALTER TABLE "Scene" ADD CONSTRAINT "Scene_rank_format" CHECK ("rank" ~ '^[0-9A-Za-z]{1,64}$');
ALTER TABLE "SceneLabel" ADD CONSTRAINT "SceneLabel_rank_format" CHECK ("rank" ~ '^[0-9A-Za-z]{1,64}$');

-- Text limits (the API validates the same limits; this is the backstop).
ALTER TABLE "Act" ADD CONSTRAINT "Act_text_lengths" CHECK (length("title") <= 200 AND length("summary") <= 5000);
ALTER TABLE "Chapter" ADD CONSTRAINT "Chapter_text_lengths" CHECK (
  length("title") <= 200 AND length("subtitle") <= 200 AND length("summary") <= 5000
);
ALTER TABLE "Scene" ADD CONSTRAINT "Scene_text_lengths" CHECK (
  length("title") <= 200 AND length("subtitle") <= 200 AND length("summary") <= 5000
  AND length("povCharacter") <= 200
);
ALTER TABLE "SceneLabel" ADD CONSTRAINT "SceneLabel_name_valid" CHECK (length(btrim("name")) BETWEEN 1 AND 60);
ALTER TABLE "OutlineTemplate" ADD CONSTRAINT "OutlineTemplate_text_valid" CHECK (
  length(btrim("name")) BETWEEN 1 AND 120 AND length("description") <= 1000
);
ALTER TABLE "OutlineTemplate" ADD CONSTRAINT "OutlineTemplate_body_valid" CHECK (
  jsonb_typeof("body") = 'object' AND pg_column_size("body") <= 262144
);

ALTER TABLE "Act" ADD CONSTRAINT "Act_version_positive" CHECK ("version" >= 1);
ALTER TABLE "Chapter" ADD CONSTRAINT "Chapter_version_positive" CHECK ("version" >= 1);
ALTER TABLE "Scene" ADD CONSTRAINT "Scene_version_positive" CHECK ("version" >= 1);
ALTER TABLE "SceneLabel" ADD CONSTRAINT "SceneLabel_version_positive" CHECK ("version" >= 1);
ALTER TABLE "OutlineTemplate" ADD CONSTRAINT "OutlineTemplate_version_positive" CHECK ("version" >= 1);

-- Label and template names are unique ignoring case and surrounding spaces.
CREATE UNIQUE INDEX "SceneLabel_novel_name_key" ON "SceneLabel" ("novelId", lower(btrim("name")));
CREATE UNIQUE INDEX "OutlineTemplate_workspace_name_key" ON "OutlineTemplate" ("workspaceId", lower(btrim("name")));
