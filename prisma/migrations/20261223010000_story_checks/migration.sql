-- P19-02 (ADR-148): story checks, their scenes and the possible contradictions found.
-- Three new tables; nothing existing changes.

-- CreateTable
CREATE TABLE "StoryCheck" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "startedById" UUID NOT NULL,
    "modelId" UUID NOT NULL,
    "modelName" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'running',
    "reason" TEXT,
    "detail" TEXT,
    "thinking" BOOLEAN NOT NULL DEFAULT false,
    "gentle" BOOLEAN NOT NULL DEFAULT true,
    "interruptions" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "StoryCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoryCheckScene" (
    "checkId" UUID NOT NULL,
    "sceneId" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'waiting',
    "reason" TEXT,
    "detail" TEXT,
    "requests" INTEGER NOT NULL DEFAULT 0,
    "seconds" INTEGER NOT NULL DEFAULT 0,
    "found" INTEGER NOT NULL DEFAULT 0,
    "leftOut" JSONB NOT NULL DEFAULT '{}',
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "StoryCheckScene_pkey" PRIMARY KEY ("checkId","sceneId")
);

-- CreateTable
CREATE TABLE "StoryFinding" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "checkId" UUID,
    "sceneId" UUID NOT NULL,
    "sceneHash" TEXT NOT NULL,
    "sceneQuote" TEXT NOT NULL,
    "sourceEntryId" UUID,
    "sourceSceneId" UUID,
    "sourceHash" TEXT NOT NULL,
    "sourceQuote" TEXT NOT NULL,
    "explanation" TEXT NOT NULL DEFAULT '',
    "certainty" TEXT NOT NULL DEFAULT 'unsure',
    "status" TEXT NOT NULL DEFAULT 'open',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StoryFinding_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoryCheck_novelId_createdAt_idx" ON "StoryCheck"("novelId", "createdAt");

-- CreateIndex
CREATE INDEX "StoryCheck_startedById_idx" ON "StoryCheck"("startedById");

-- CreateIndex
CREATE INDEX "StoryCheckScene_sceneId_idx" ON "StoryCheckScene"("sceneId");

-- CreateIndex
CREATE INDEX "StoryFinding_novelId_status_idx" ON "StoryFinding"("novelId", "status");

-- CreateIndex
CREATE INDEX "StoryFinding_sceneId_idx" ON "StoryFinding"("sceneId");

-- CreateIndex
CREATE INDEX "StoryFinding_sourceEntryId_idx" ON "StoryFinding"("sourceEntryId");

-- CreateIndex
CREATE INDEX "StoryFinding_sourceSceneId_idx" ON "StoryFinding"("sourceSceneId");

-- CreateIndex
CREATE INDEX "StoryFinding_checkId_idx" ON "StoryFinding"("checkId");

-- AddForeignKey
ALTER TABLE "StoryCheck" ADD CONSTRAINT "StoryCheck_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryCheck" ADD CONSTRAINT "StoryCheck_startedById_fkey" FOREIGN KEY ("startedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryCheckScene" ADD CONSTRAINT "StoryCheckScene_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "StoryCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryCheckScene" ADD CONSTRAINT "StoryCheckScene_sceneId_fkey" FOREIGN KEY ("sceneId") REFERENCES "Scene"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryFinding" ADD CONSTRAINT "StoryFinding_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryFinding" ADD CONSTRAINT "StoryFinding_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "StoryCheck"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryFinding" ADD CONSTRAINT "StoryFinding_sceneId_fkey" FOREIGN KEY ("sceneId") REFERENCES "Scene"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryFinding" ADD CONSTRAINT "StoryFinding_sourceEntryId_workspaceId_fkey" FOREIGN KEY ("sourceEntryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryFinding" ADD CONSTRAINT "StoryFinding_sourceSceneId_fkey" FOREIGN KEY ("sourceSceneId") REFERENCES "Scene"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Hand-written: only known states, one source per finding, one running check per workspace.
ALTER TABLE "StoryCheck" ADD CONSTRAINT "StoryCheck_state" CHECK ("state" IN ('running', 'paused', 'finished'));
ALTER TABLE "StoryCheckScene" ADD CONSTRAINT "StoryCheckScene_state" CHECK ("state" IN ('waiting', 'checked', 'not_checked', 'skipped') AND ("state" NOT IN ('not_checked', 'skipped') OR "reason" IS NOT NULL));
ALTER TABLE "StoryFinding" ADD CONSTRAINT "StoryFinding_status" CHECK ("status" IN ('open', 'to_fix', 'dismissed', 'resolved'));
ALTER TABLE "StoryFinding" ADD CONSTRAINT "StoryFinding_source" CHECK (("sourceEntryId" IS NULL) <> ("sourceSceneId" IS NULL));
CREATE UNIQUE INDEX "StoryCheck_one_running" ON "StoryCheck"("workspaceId") WHERE "state" = 'running';
