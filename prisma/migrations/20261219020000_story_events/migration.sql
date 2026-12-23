-- Phase 14 (P14-02, ADR-128): story events with dates in story time, linked to entries and scenes.
-- CreateEnum
CREATE TYPE "StoryEventKind" AS ENUM ('event', 'birth', 'death', 'marriage');

-- CreateEnum
CREATE TYPE "DateCertainty" AS ENUM ('exact', 'approximate', 'uncertain');

-- CreateTable
CREATE TABLE "StoryEvent" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID,
    "seriesId" UUID,
    "calendarId" UUID,
    "title" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "kind" "StoryEventKind" NOT NULL DEFAULT 'event',
    "startYear" INTEGER NOT NULL,
    "startMonth" INTEGER,
    "startDay" INTEGER,
    "endYear" INTEGER,
    "endMonth" INTEGER,
    "endDay" INTEGER,
    "certainty" "DateCertainty" NOT NULL DEFAULT 'exact',
    "color" TEXT,
    "sortFirst" BIGINT NOT NULL,
    "sortLast" BIGINT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "archivedAt" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StoryEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoryEventLink" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "eventId" UUID NOT NULL,
    "entryId" UUID,
    "sceneId" UUID,
    "novelId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoryEventLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StoryEvent_novelId_idx" ON "StoryEvent"("novelId");

-- CreateIndex
CREATE INDEX "StoryEvent_seriesId_idx" ON "StoryEvent"("seriesId");

-- CreateIndex
CREATE INDEX "StoryEvent_calendarId_sortFirst_idx" ON "StoryEvent"("calendarId", "sortFirst");

-- CreateIndex
CREATE UNIQUE INDEX "StoryEvent_id_workspaceId_key" ON "StoryEvent"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "StoryEventLink_entryId_idx" ON "StoryEventLink"("entryId");

-- CreateIndex
CREATE INDEX "StoryEventLink_sceneId_idx" ON "StoryEventLink"("sceneId");

-- CreateIndex
CREATE UNIQUE INDEX "StoryEventLink_eventId_entryId_key" ON "StoryEventLink"("eventId", "entryId");

-- CreateIndex
CREATE UNIQUE INDEX "StoryEventLink_eventId_sceneId_key" ON "StoryEventLink"("eventId", "sceneId");

-- AddForeignKey
ALTER TABLE "StoryEvent" ADD CONSTRAINT "StoryEvent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryEvent" ADD CONSTRAINT "StoryEvent_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryEvent" ADD CONSTRAINT "StoryEvent_seriesId_workspaceId_fkey" FOREIGN KEY ("seriesId", "workspaceId") REFERENCES "Series"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryEvent" ADD CONSTRAINT "StoryEvent_calendarId_workspaceId_fkey" FOREIGN KEY ("calendarId", "workspaceId") REFERENCES "StoryCalendar"("id", "workspaceId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryEventLink" ADD CONSTRAINT "StoryEventLink_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryEventLink" ADD CONSTRAINT "StoryEventLink_eventId_workspaceId_fkey" FOREIGN KEY ("eventId", "workspaceId") REFERENCES "StoryEvent"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryEventLink" ADD CONSTRAINT "StoryEventLink_entryId_workspaceId_fkey" FOREIGN KEY ("entryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoryEventLink" ADD CONSTRAINT "StoryEventLink_sceneId_novelId_fkey" FOREIGN KEY ("sceneId", "novelId") REFERENCES "Scene"("id", "novelId") ON DELETE CASCADE ON UPDATE CASCADE;


-- Checks (ADR-128): one novel or one series; bounded text; a day needs a month, a month
-- lies in 1..24 and a day in 1..100 (the calendar's own lengths are checked by the service);
-- an end needs its year; the sort span is ordered.
ALTER TABLE "StoryEvent"
  ADD CONSTRAINT "StoryEvent_scope_check" CHECK (("novelId" IS NULL) <> ("seriesId" IS NULL)),
  ADD CONSTRAINT "StoryEvent_title_check" CHECK (char_length("title") BETWEEN 1 AND 200),
  ADD CONSTRAINT "StoryEvent_notes_check" CHECK (char_length("notes") <= 5000),
  ADD CONSTRAINT "StoryEvent_start_check" CHECK (
    abs("startYear") <= 1000000
    AND ("startMonth" IS NULL OR "startMonth" BETWEEN 1 AND 24)
    AND ("startDay" IS NULL OR ("startMonth" IS NOT NULL AND "startDay" BETWEEN 1 AND 100))
  ),
  ADD CONSTRAINT "StoryEvent_end_check" CHECK (
    ("endYear" IS NULL AND "endMonth" IS NULL AND "endDay" IS NULL)
    OR (
      abs("endYear") <= 1000000
      AND ("endMonth" IS NULL OR "endMonth" BETWEEN 1 AND 24)
      AND ("endDay" IS NULL OR ("endMonth" IS NOT NULL AND "endDay" BETWEEN 1 AND 100))
    )
  ),
  ADD CONSTRAINT "StoryEvent_sort_check" CHECK ("sortFirst" <= "sortLast"),
  ADD CONSTRAINT "StoryEvent_version_check" CHECK ("version" >= 1);

-- A link points at exactly one thing: a Codex entry, or a scene (with its novel).
ALTER TABLE "StoryEventLink" ADD CONSTRAINT "StoryEventLink_one_target_check" CHECK (
  ("entryId" IS NOT NULL AND "sceneId" IS NULL AND "novelId" IS NULL)
  OR ("entryId" IS NULL AND "sceneId" IS NOT NULL AND "novelId" IS NOT NULL)
);
