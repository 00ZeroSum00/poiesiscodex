-- P17-02 (ADR-137): an optional book number per novel in a series (0 for a prequel, 1.5 for a
-- novella, gaps allowed). A label only: the reading order stays "seriesRank".
-- Adds one nullable column; nothing existing changes.

-- AlterTable
ALTER TABLE "Novel" ADD COLUMN "seriesNumber" DECIMAL(6,2);

-- CreateIndex: one book per number in a series (books in the trash keep theirs).
CREATE UNIQUE INDEX "Novel_seriesId_seriesNumber_key" ON "Novel"("seriesId", "seriesNumber");

-- Hand-written: a number only inside a series, between 0 and 9999.99.
ALTER TABLE "Novel" ADD CONSTRAINT "Novel_seriesNumber_membership" CHECK ("seriesNumber" IS NULL OR "seriesId" IS NOT NULL);
ALTER TABLE "Novel" ADD CONSTRAINT "Novel_seriesNumber_range" CHECK ("seriesNumber" IS NULL OR ("seriesNumber" >= 0 AND "seriesNumber" <= 9999.99));
