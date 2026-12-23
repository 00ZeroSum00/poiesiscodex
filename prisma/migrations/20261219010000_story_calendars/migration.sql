-- Phase 14 (P14-01, ADR-128): calendars the author defines for story dates.
-- CreateTable
CREATE TABLE "StoryCalendar" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID,
    "seriesId" UUID,
    "name" TEXT NOT NULL,
    "months" JSONB NOT NULL,
    "eras" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StoryCalendar_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoryCalendar_novelId_idx" ON "StoryCalendar"("novelId");

-- CreateIndex
CREATE INDEX "StoryCalendar_seriesId_idx" ON "StoryCalendar"("seriesId");

-- CreateIndex
CREATE UNIQUE INDEX "StoryCalendar_id_workspaceId_key" ON "StoryCalendar"("id", "workspaceId");

-- AddForeignKey
ALTER TABLE "StoryCalendar" ADD CONSTRAINT "StoryCalendar_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryCalendar" ADD CONSTRAINT "StoryCalendar_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryCalendar" ADD CONSTRAINT "StoryCalendar_seriesId_workspaceId_fkey" FOREIGN KEY ("seriesId", "workspaceId") REFERENCES "Series"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Checks (ADR-128): one novel or one series; bounded name and lists (the service checks the rest).
ALTER TABLE "StoryCalendar"
  ADD CONSTRAINT "StoryCalendar_scope_check" CHECK (("novelId" IS NULL) <> ("seriesId" IS NULL)),
  ADD CONSTRAINT "StoryCalendar_name_check" CHECK (char_length("name") BETWEEN 1 AND 80),
  ADD CONSTRAINT "StoryCalendar_months_check" CHECK (jsonb_typeof("months") = 'array' AND jsonb_array_length("months") BETWEEN 1 AND 24),
  ADD CONSTRAINT "StoryCalendar_eras_check" CHECK (jsonb_typeof("eras") = 'array' AND jsonb_array_length("eras") BETWEEN 1 AND 12),
  ADD CONSTRAINT "StoryCalendar_version_check" CHECK ("version" >= 1);
