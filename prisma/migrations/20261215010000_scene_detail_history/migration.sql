-- Phase 12 (ADR-114): history of scene detail changes (PLN-015). Adds a table; changes nothing else.

-- CreateEnum
CREATE TYPE "SceneDetailReason" AS ENUM ('changed', 'restored');

-- CreateTable
CREATE TABLE "SceneDetailChange" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "sceneId" UUID NOT NULL,
    "changes" JSONB NOT NULL,
    "sceneVersion" INTEGER NOT NULL,
    "reason" "SceneDetailReason" NOT NULL,
    "restoredFromId" UUID,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SceneDetailChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SceneDetailChange_sceneId_createdAt_idx" ON "SceneDetailChange"("sceneId", "createdAt");

-- CreateIndex
CREATE INDEX "SceneDetailChange_novelId_idx" ON "SceneDetailChange"("novelId");

-- AddForeignKey
ALTER TABLE "SceneDetailChange" ADD CONSTRAINT "SceneDetailChange_sceneId_novelId_fkey" FOREIGN KEY ("sceneId", "novelId") REFERENCES "Scene"("id", "novelId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SceneDetailChange" ADD CONSTRAINT "SceneDetailChange_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

