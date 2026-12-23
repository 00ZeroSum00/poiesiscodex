// Zod schema for the synthetic fixture library. Test-only; the production schemas live in src/shared
// from Phase 1 onward. Keeping fixtures validated means later phases can trust them.
import { z } from "zod";

const slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "fixture ids are lowercase slugs");

const scope = z.union([z.strictObject({ novelId: slug }), z.strictObject({ seriesId: slug })]);

const chapter = z.strictObject({
  id: slug,
  title: z.string().min(1),
  scenes: z.array(slug).min(1),
});
const act = z.strictObject({
  id: slug,
  title: z.string().min(1),
  chapters: z.array(chapter).min(1),
});

export const fixtureSchema = z.strictObject({
  fixtureVersion: z.literal(1),
  description: z.string(),
  series: z.array(
    z.strictObject({ id: slug, title: z.string().min(1), novels: z.array(slug).min(1) }),
  ),
  novels: z.array(
    z.strictObject({
      id: slug,
      title: z.string().min(1),
      seriesId: slug.nullable(),
      authorName: z.string().min(1),
      defaultPov: z.enum(["first", "second", "third-limited", "third-omniscient"]),
      defaultTense: z.enum(["past", "present", "future"]),
      language: z.string().min(2),
      acts: z.array(act).min(1),
    }),
  ),
  scenes: z.array(
    z.strictObject({
      id: slug,
      title: z.string().min(1),
      povEntryId: slug.nullable(),
      aiExcluded: z.boolean(),
      summary: z.string(),
      prose: z.string(),
    }),
  ),
  codexEntries: z.array(
    z.strictObject({
      id: slug,
      scope,
      type: z.enum(["character", "location", "item", "lore", "subplot", "other"]),
      name: z.string().min(1),
      aliases: z.array(z.string().min(1)),
      aiVisibility: z.enum(["always", "whenDetected", "manualOnly", "never"]),
      caseSensitive: z.boolean(),
      description: z.string(),
    }),
  ),
  progressions: z.array(
    z.strictObject({
      id: slug,
      entryId: slug,
      anchorSceneId: slug,
      operation: z.enum(["append", "replace"]),
      sequence: z.number().int().positive(),
      value: z.string().min(1),
    }),
  ),
  sceneReferences: z.array(
    z.strictObject({
      sceneId: slug,
      entryId: slug,
      provenance: z.enum(["manual", "extraction", "aiAccepted"]),
    }),
  ),
  snippets: z.array(
    z.strictObject({
      id: slug,
      scope,
      title: z.string().min(1),
      archived: z.boolean(),
      body: z.string(),
    }),
  ),
  expectations: z.strictObject({
    storyStateAtScene: z.array(
      z.strictObject({ entryId: slug, sceneId: slug, description: z.string() }),
    ),
    ambiguousAliases: z.array(z.string()),
    markersNeverInSceneLocalContextBefore: z.array(
      z.strictObject({ marker: z.string().min(1), untilSceneId: slug.nullable() }),
    ),
  }),
});

export type Fixture = z.infer<typeof fixtureSchema>;
