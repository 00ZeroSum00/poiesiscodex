-- P17-03 (ADR-138): more family roles, and the words chosen for each side.
-- Existing links keep their role and meaning; their words are "neutral" (as shown before).

-- AlterEnum: one way, from the elder (source) to the younger (target)
ALTER TYPE "FamilyRole" ADD VALUE 'parent_step';
ALTER TYPE "FamilyRole" ADD VALUE 'grandparent';
ALTER TYPE "FamilyRole" ADD VALUE 'aunt_uncle';
-- AlterEnum: mutual
ALTER TYPE "FamilyRole" ADD VALUE 'engaged';
ALTER TYPE "FamilyRole" ADD VALUE 'married';
ALTER TYPE "FamilyRole" ADD VALUE 'divorced';
ALTER TYPE "FamilyRole" ADD VALUE 'sibling';
ALTER TYPE "FamilyRole" ADD VALUE 'half_sibling';
ALTER TYPE "FamilyRole" ADD VALUE 'step_sibling';
ALTER TYPE "FamilyRole" ADD VALUE 'cousin';

-- CreateEnum
CREATE TYPE "FamilyWord" AS ENUM ('neutral', 'masculine', 'feminine');

-- AlterTable
ALTER TABLE "CodexRelation" ADD COLUMN "sourceWord" "FamilyWord" NOT NULL DEFAULT 'neutral',
ADD COLUMN "targetWord" "FamilyWord" NOT NULL DEFAULT 'neutral';

-- Hand-written: the direction follows the role (compared as text, because values added
-- above can't be used as enum literals in the same transaction).
ALTER TABLE "CodexRelation" DROP CONSTRAINT "CodexRelation_family_direction_check";
ALTER TABLE "CodexRelation" ADD CONSTRAINT "CodexRelation_family_direction_check" CHECK (
  "family"::text = 'none'
  OR ("family"::text IN ('parent_biological', 'parent_other', 'parent_step', 'grandparent', 'aunt_uncle') AND "directional")
  OR ("family"::text IN ('partner', 'engaged', 'married', 'divorced', 'sibling', 'half_sibling', 'step_sibling', 'cousin') AND NOT "directional")
);

-- Words only on family links.
ALTER TABLE "CodexRelation" ADD CONSTRAINT "CodexRelation_family_words_check" CHECK (
  "family"::text <> 'none' OR ("sourceWord" = 'neutral' AND "targetWord" = 'neutral')
);
