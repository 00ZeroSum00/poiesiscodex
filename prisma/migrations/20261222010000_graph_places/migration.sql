-- P18-03 (ADR-143): where the author put entries in a novel's graph, kept between visits.
-- One new table; nothing existing changes.

-- CreateTable
CREATE TABLE "GraphPlace" (
    "novelId" UUID NOT NULL,
    "entryId" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "x" DOUBLE PRECISION NOT NULL,
    "y" DOUBLE PRECISION NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "GraphPlace_pkey" PRIMARY KEY ("novelId","entryId")
);

-- CreateIndex
CREATE INDEX "GraphPlace_entryId_idx" ON "GraphPlace"("entryId");

-- AddForeignKey
ALTER TABLE "GraphPlace" ADD CONSTRAINT "GraphPlace_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GraphPlace" ADD CONSTRAINT "GraphPlace_entryId_workspaceId_fkey" FOREIGN KEY ("entryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written: a finite place within the graph's plane (also refuses NaN and infinity).
ALTER TABLE "GraphPlace" ADD CONSTRAINT "GraphPlace_range" CHECK ("x" BETWEEN -10000 AND 10000 AND "y" BETWEEN -10000 AND 10000);
