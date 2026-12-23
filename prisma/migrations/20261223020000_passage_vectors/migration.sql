-- P19-04 (ADR-150): search by meaning. Three new tables; nothing existing changes.

-- CreateTable
CREATE TABLE "MeaningIndex" (
    "workspaceId" UUID NOT NULL,
    "modelId" UUID NOT NULL,
    "modelName" TEXT NOT NULL,
    "paused" TEXT,
    "problem" TEXT,
    "retryAt" TIMESTAMPTZ(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "workingSince" TIMESTAMPTZ(3),
    "interruptions" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MeaningIndex_pkey" PRIMARY KEY ("workspaceId")
);

-- CreateTable
CREATE TABLE "MeaningNovel" (
    "novelId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "readyAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MeaningNovel_pkey" PRIMARY KEY ("novelId")
);

-- CreateTable
CREATE TABLE "PassageIndex" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "sceneId" UUID,
    "entryId" UUID,
    "snippetId" UUID,
    "stamp" TEXT NOT NULL,
    "failed" BOOLEAN NOT NULL DEFAULT false,
    "hashes" TEXT[],
    "vectors" BYTEA NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PassageIndex_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MeaningNovel_workspaceId_idx" ON "MeaningNovel"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "MeaningNovel_novelId_workspaceId_key" ON "MeaningNovel"("novelId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "PassageIndex_sceneId_key" ON "PassageIndex"("sceneId");

-- CreateIndex
CREATE UNIQUE INDEX "PassageIndex_entryId_key" ON "PassageIndex"("entryId");

-- CreateIndex
CREATE UNIQUE INDEX "PassageIndex_snippetId_key" ON "PassageIndex"("snippetId");

-- CreateIndex
CREATE INDEX "PassageIndex_workspaceId_idx" ON "PassageIndex"("workspaceId");

-- AddForeignKey
ALTER TABLE "MeaningIndex" ADD CONSTRAINT "MeaningIndex_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeaningNovel" ADD CONSTRAINT "MeaningNovel_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MeaningNovel" ADD CONSTRAINT "MeaningNovel_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "MeaningIndex"("workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassageIndex" ADD CONSTRAINT "PassageIndex_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "MeaningIndex"("workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassageIndex" ADD CONSTRAINT "PassageIndex_sceneId_fkey" FOREIGN KEY ("sceneId") REFERENCES "Scene"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassageIndex" ADD CONSTRAINT "PassageIndex_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "CodexEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PassageIndex" ADD CONSTRAINT "PassageIndex_snippetId_fkey" FOREIGN KEY ("snippetId") REFERENCES "Snippet"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- A row belongs to exactly one scene, entry or musing, and goes with it.
ALTER TABLE "PassageIndex" ADD CONSTRAINT "PassageIndex_one_source"
  CHECK (num_nonnulls("sceneId", "entryId", "snippetId") = 1);
