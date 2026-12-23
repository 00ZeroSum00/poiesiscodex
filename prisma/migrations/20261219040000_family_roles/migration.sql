-- CreateEnum
CREATE TYPE "FamilyRole" AS ENUM ('none', 'parent_biological', 'parent_other', 'partner');

-- AlterTable
ALTER TABLE "CodexRelation" ADD COLUMN     "family" "FamilyRole" NOT NULL DEFAULT 'none';


-- Every existing relation is "none" (ADR-130): nothing about it changes.

-- A parent link is one way, from parent to child; a partner link is mutual.
ALTER TABLE "CodexRelation" ADD CONSTRAINT "CodexRelation_family_direction_check" CHECK (
  "family" = 'none'
  OR ("family" IN ('parent_biological', 'parent_other') AND "directional")
  OR ("family" = 'partner' AND NOT "directional")
);

-- At most one family link between two entries, whichever way round it was written.
CREATE UNIQUE INDEX "CodexRelation_one_family_link" ON "CodexRelation" (
  LEAST("sourceId", "targetId"),
  GREATEST("sourceId", "targetId")
) WHERE "family" <> 'none';
