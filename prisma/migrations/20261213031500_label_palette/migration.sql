-- Story label colours follow the palette in DESIGN.md §3 (ADR-045, corrected): the first
-- migration used placeholder names. Renaming keeps any existing label's colour.
ALTER TYPE "LabelColor" RENAME VALUE 'red' TO 'madder';
ALTER TYPE "LabelColor" RENAME VALUE 'amber' TO 'ochre';
ALTER TYPE "LabelColor" RENAME VALUE 'green' TO 'moss';
ALTER TYPE "LabelColor" RENAME VALUE 'teal' TO 'verdigris';
ALTER TYPE "LabelColor" RENAME VALUE 'blue' TO 'indigo';
ALTER TYPE "LabelColor" RENAME VALUE 'violet' TO 'plum';
ALTER TYPE "LabelColor" RENAME VALUE 'pink' TO 'rust';
ALTER TYPE "LabelColor" ADD VALUE 'sand';
ALTER TYPE "LabelColor" ADD VALUE 'graphite';
