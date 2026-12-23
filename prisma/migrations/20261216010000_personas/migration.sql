-- Phase 13 (ADR-121): the model each persona prefers, and the persona a run used.

-- AlterTable
ALTER TABLE "GenerationRun" ADD COLUMN     "personaRef" TEXT;

-- CreateTable
CREATE TABLE "PersonaModel" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "personaRef" TEXT NOT NULL,
    "modelId" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PersonaModel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PersonaModel_modelId_idx" ON "PersonaModel"("modelId");

-- CreateIndex
CREATE UNIQUE INDEX "PersonaModel_workspaceId_personaRef_key" ON "PersonaModel"("workspaceId", "personaRef");

-- AddForeignKey
ALTER TABLE "PersonaModel" ADD CONSTRAINT "PersonaModel_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonaModel" ADD CONSTRAINT "PersonaModel_modelId_workspaceId_fkey" FOREIGN KEY ("modelId", "workspaceId") REFERENCES "ModelDefinition"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

