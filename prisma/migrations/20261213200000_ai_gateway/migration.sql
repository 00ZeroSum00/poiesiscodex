-- Phase 7 (ADR-079…084): AI provider gateway. Adds tables only.

-- CreateEnum
CREATE TYPE "ProviderType" AS ENUM ('mock', 'ollama', 'openai_compatible');

-- CreateEnum
CREATE TYPE "ProviderLocation" AS ENUM ('local', 'cloud');

-- CreateEnum
CREATE TYPE "GenerationStatus" AS ENUM ('queued', 'running', 'completed', 'canceled', 'failed', 'interrupted');

-- CreateTable
CREATE TABLE "ModelConnection" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "type" "ProviderType" NOT NULL,
    "baseUrl" TEXT NOT NULL,
    "location" "ProviderLocation" NOT NULL DEFAULT 'local',
    "secret" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "cloudConsentAt" TIMESTAMPTZ(3),
    "timeoutMs" INTEGER NOT NULL DEFAULT 300000,
    "maxConcurrency" INTEGER NOT NULL DEFAULT 1,
    "lastTestAt" TIMESTAMPTZ(3),
    "lastTestOk" BOOLEAN,
    "lastTestError" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "archivedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ModelConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModelDefinition" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "modelId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "discovered" JSONB NOT NULL DEFAULT '{}',
    "overrides" JSONB NOT NULL DEFAULT '{}',
    "defaults" JSONB NOT NULL DEFAULT '{}',
    "available" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastSeenAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ModelDefinition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModelCollection" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ModelCollection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ModelCollectionItem" (
    "collectionId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "modelId" UUID NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "ModelCollectionItem_pkey" PRIMARY KEY ("collectionId","modelId")
);

-- CreateTable
CREATE TABLE "GenerationRun" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "connectionId" UUID,
    "modelId" UUID,
    "providerType" "ProviderType" NOT NULL,
    "providerName" TEXT NOT NULL,
    "providerLocation" "ProviderLocation" NOT NULL,
    "modelName" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "status" "GenerationStatus" NOT NULL DEFAULT 'queued',
    "parameters" JSONB NOT NULL DEFAULT '{}',
    "inputChars" INTEGER NOT NULL DEFAULT 0,
    "inputSha256" TEXT,
    "inputTokensEstimate" INTEGER NOT NULL DEFAULT 0,
    "usage" JSONB,
    "output" TEXT NOT NULL DEFAULT '',
    "reasoning" TEXT NOT NULL DEFAULT '',
    "finishReason" TEXT,
    "errorCategory" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMPTZ(3),
    "firstTokenAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),
    "cancelRequestedAt" TIMESTAMPTZ(3),

    CONSTRAINT "GenerationRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ModelConnection_workspaceId_idx" ON "ModelConnection"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ModelConnection_id_workspaceId_key" ON "ModelConnection"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "ModelDefinition_workspaceId_idx" ON "ModelDefinition"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ModelDefinition_id_workspaceId_key" ON "ModelDefinition"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ModelDefinition_connectionId_modelId_key" ON "ModelDefinition"("connectionId", "modelId");

-- CreateIndex
CREATE INDEX "ModelCollection_workspaceId_idx" ON "ModelCollection"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ModelCollection_id_workspaceId_key" ON "ModelCollection"("id", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ModelCollection_workspaceId_name_key" ON "ModelCollection"("workspaceId", "name");

-- CreateIndex
CREATE INDEX "ModelCollectionItem_modelId_idx" ON "ModelCollectionItem"("modelId");

-- CreateIndex
CREATE INDEX "GenerationRun_workspaceId_createdAt_idx" ON "GenerationRun"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "GenerationRun_userId_createdAt_idx" ON "GenerationRun"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "GenerationRun_status_idx" ON "GenerationRun"("status");

-- AddForeignKey
ALTER TABLE "ModelConnection" ADD CONSTRAINT "ModelConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelDefinition" ADD CONSTRAINT "ModelDefinition_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelDefinition" ADD CONSTRAINT "ModelDefinition_connectionId_workspaceId_fkey" FOREIGN KEY ("connectionId", "workspaceId") REFERENCES "ModelConnection"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelCollection" ADD CONSTRAINT "ModelCollection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelCollectionItem" ADD CONSTRAINT "ModelCollectionItem_collectionId_workspaceId_fkey" FOREIGN KEY ("collectionId", "workspaceId") REFERENCES "ModelCollection"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ModelCollectionItem" ADD CONSTRAINT "ModelCollectionItem_modelId_workspaceId_fkey" FOREIGN KEY ("modelId", "workspaceId") REFERENCES "ModelDefinition"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GenerationRun" ADD CONSTRAINT "GenerationRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GenerationRun" ADD CONSTRAINT "GenerationRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GenerationRun" ADD CONSTRAINT "GenerationRun_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "ModelConnection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GenerationRun" ADD CONSTRAINT "GenerationRun_modelId_fkey" FOREIGN KEY ("modelId") REFERENCES "ModelDefinition"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Checks the services also enforce, so a bad row cannot be written directly either.
ALTER TABLE "ModelConnection"
  ADD CONSTRAINT "ModelConnection_name_check" CHECK (btrim("name") <> '' AND char_length("name") <= 80),
  ADD CONSTRAINT "ModelConnection_timeout_check" CHECK ("timeoutMs" BETWEEN 5000 AND 1800000),
  ADD CONSTRAINT "ModelConnection_concurrency_check" CHECK ("maxConcurrency" BETWEEN 1 AND 8),
  ADD CONSTRAINT "ModelConnection_cloud_consent_check" CHECK ("location" = 'local' OR "cloudConsentAt" IS NOT NULL OR NOT "enabled");
ALTER TABLE "ModelDefinition"
  ADD CONSTRAINT "ModelDefinition_name_check" CHECK (btrim("modelId") <> '' AND char_length("modelId") <= 200);
ALTER TABLE "ModelCollection"
  ADD CONSTRAINT "ModelCollection_name_check" CHECK (btrim("name") <> '' AND char_length("name") <= 80);
