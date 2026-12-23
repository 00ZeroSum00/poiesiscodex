-- P18-06 (ADR-146): PDFs made in the background, kept for a day for downloading.
-- One new table; nothing existing changes.

-- CreateTable
CREATE TABLE "PdfExport" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "novelId" UUID NOT NULL,
    "requestedById" UUID NOT NULL,
    "request" JSONB NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'waiting',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "fileName" TEXT NOT NULL DEFAULT '',
    "pages" INTEGER,
    "bytes" INTEGER,
    "missing" TEXT NOT NULL DEFAULT '',
    "data" BYTEA,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PdfExport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PdfExport_novelId_requestedById_idx" ON "PdfExport"("novelId", "requestedById");

-- CreateIndex
CREATE INDEX "PdfExport_requestedById_idx" ON "PdfExport"("requestedById");

-- CreateIndex
CREATE INDEX "PdfExport_expiresAt_idx" ON "PdfExport"("expiresAt");

-- AddForeignKey
ALTER TABLE "PdfExport" ADD CONSTRAINT "PdfExport_novelId_workspaceId_fkey" FOREIGN KEY ("novelId", "workspaceId") REFERENCES "Novel"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PdfExport" ADD CONSTRAINT "PdfExport_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Hand-written: only the states the job sets, and a ready one has its file.
ALTER TABLE "PdfExport" ADD CONSTRAINT "PdfExport_state" CHECK ("state" IN ('waiting', 'working', 'ready', 'failed') AND ("state" <> 'ready' OR ("data" IS NOT NULL AND "pages" IS NOT NULL AND "bytes" IS NOT NULL)));
