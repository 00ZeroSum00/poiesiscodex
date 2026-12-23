// Demo library for `pnpm seed:demo` (P2-10), loaded from the approved synthetic fixture
// library (tests/fixtures/synthetic-library.json, decision C-04): the series "The Salt
// Ledger" with two books, the standalone "Orchard of Clocks", and the unrelated "Glass
// Harbor". All of it is original synthetic content. Each demo novel comes with its acts,
// chapters and scenes (Phase 3); a scene's point of view is the fixture character's name
// until Codex entries arrive in Phase 5. Each scene's fixture prose becomes its first saved
// version (Phase 4), one paragraph per line.
//
// Idempotent: each item gets a stable id derived from the workspace and its fixture slug,
// and is only inserted when missing. Running it again adds nothing, and it never changes
// or removes anything that already exists. A novel's outline is only added together with
// the novel itself, so an outline the owner has edited is never touched.
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { generateKeyBetween, generateNKeysBetween } from "fractional-indexing";
import type pg from "pg";
import { fixtureSchema, type Fixture } from "../../tests/fixtures/schema.ts";
import { docWordCount } from "../../src/shared/text/word-count.ts";

const FIXTURE_URL = new URL("../../tests/fixtures/synthetic-library.json", import.meta.url);

export function loadFixture(): Fixture {
  return fixtureSchema.parse(JSON.parse(readFileSync(FIXTURE_URL, "utf8")));
}

const POV: Record<string, string> = {
  first: "first",
  second: "second",
  "third-limited": "third_limited",
  "third-omniscient": "third_omniscient",
};
const TENSE: Record<string, string> = { past: "past", present: "present" };

/** A stable UUID-formatted id (version 8, "custom") for a fixture slug in one workspace. */
export function demoId(workspaceId: string, slug: string): string {
  const hex = createHash("sha256").update(`poiesis-demo:${workspaceId}:${slug}`).digest("hex");
  const variant = ((parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export interface SeedResult {
  workspaceId: string;
  series: number;
  novels: number;
  scenes: number;
}

async function maxRank(client: pg.Client, sql: string, param: string): Promise<string | null> {
  const result = await client.query<{ rank: string | null }>(sql, [param]);
  return result.rows[0]?.rank ?? null;
}

/** Adds whatever demo items are missing to the owner's workspace, in one transaction. */
export async function seedDemo(client: pg.Client, now = new Date()): Promise<SeedResult> {
  const fixture = loadFixture();
  await client.query("BEGIN");
  try {
    const owner = await client.query<{ userId: string; workspaceId: string }>(
      `SELECT u."id" AS "userId", m."workspaceId"
         FROM "User" u JOIN "Membership" m ON m."userId" = u."id" AND m."role" = 'owner'
        WHERE u."role" = 'owner'
        ORDER BY m."createdAt" LIMIT 1`,
    );
    const row = owner.rows[0];
    if (!row) throw new Error("No owner account yet. Create the owner account first.");
    const { userId, workspaceId } = row;
    // The app's library lock: ranks can't collide with edits made at the same time.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `poiesis.library:${workspaceId}`,
    ]);

    const audit = async (action: string, objectType: string, objectId: string) => {
      await client.query(
        `INSERT INTO "AuditEvent" ("id", "actorId", "action", "objectType", "objectId", "metadata", "at")
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          randomUUID(),
          userId,
          action,
          objectType,
          objectId,
          JSON.stringify({ source: "seed_demo" }),
          now,
        ],
      );
    };
    const exists = async (table: "Novel" | "Series", id: string) =>
      ((await client.query(`SELECT 1 FROM "${table}" WHERE "id" = $1`, [id])).rowCount ?? 0) > 0;

    let seriesAdded = 0;
    for (const series of fixture.series) {
      const id = demoId(workspaceId, series.id);
      if (await exists("Series", id)) continue;
      const rank = generateKeyBetween(
        await maxRank(
          client,
          `SELECT max("libraryRank") AS rank FROM "Series" WHERE "workspaceId" = $1`,
          workspaceId,
        ),
        null,
      );
      await client.query(
        `INSERT INTO "Series" ("id", "workspaceId", "title", "libraryRank", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $5)`,
        [id, workspaceId, series.title, rank, now],
      );
      await audit("series.create", "series", id);
      seriesAdded += 1;
    }

    // Series books in the fixture's reading order, then standalone novels.
    const ordered = [
      ...fixture.series.flatMap((series) =>
        series.novels.map((slug) => fixture.novels.find((novel) => novel.id === slug)),
      ),
      ...fixture.novels.filter((novel) => novel.seriesId === null),
    ].filter((novel) => novel !== undefined);

    let novelsAdded = 0;
    let scenesAdded = 0;
    for (const novel of ordered) {
      const id = demoId(workspaceId, novel.id);
      if (await exists("Novel", id)) continue;
      const seriesId = novel.seriesId ? demoId(workspaceId, novel.seriesId) : null;
      const libraryRank = generateKeyBetween(
        await maxRank(
          client,
          `SELECT max("libraryRank") AS rank FROM "Novel" WHERE "workspaceId" = $1`,
          workspaceId,
        ),
        null,
      );
      const seriesRank = seriesId
        ? generateKeyBetween(
            await maxRank(
              client,
              `SELECT max("seriesRank") AS rank FROM "Novel" WHERE "seriesId" = $1`,
              seriesId,
            ),
            null,
          )
        : null;
      await client.query(
        `INSERT INTO "Novel" ("id", "workspaceId", "seriesId", "seriesRank", "title", "authorName",
           "defaultPov", "defaultTense", "language", "libraryRank", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, $6, $7::"NarrativePov", $8::"NarrativeTense", $9, $10, $11, $11)`,
        [
          id,
          workspaceId,
          seriesId,
          seriesRank,
          novel.title,
          novel.authorName,
          POV[novel.defaultPov] ?? null,
          TENSE[novel.defaultTense] ?? null,
          novel.language,
          libraryRank,
          now,
        ],
      );
      await audit("novel.create", "novel", id);
      novelsAdded += 1;

      // The novel's outline, in the fixture's order.
      const actRanks = generateNKeysBetween(null, null, novel.acts.length);
      for (const [a, act] of novel.acts.entries()) {
        const actId = demoId(workspaceId, act.id);
        await client.query(
          `INSERT INTO "Act" ("id", "workspaceId", "novelId", "rank", "title", "createdAt", "updatedAt")
           VALUES ($1, $2, $3, $4, $5, $6, $6)`,
          [actId, workspaceId, id, actRanks[a], act.title, now],
        );
        const chapterRanks = generateNKeysBetween(null, null, act.chapters.length);
        for (const [c, chapter] of act.chapters.entries()) {
          const chapterId = demoId(workspaceId, chapter.id);
          await client.query(
            `INSERT INTO "Chapter" ("id", "workspaceId", "novelId", "actId", "rank", "title", "createdAt", "updatedAt")
             VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`,
            [chapterId, workspaceId, id, actId, chapterRanks[c], chapter.title, now],
          );
          const sceneRanks = generateNKeysBetween(null, null, chapter.scenes.length);
          for (const [i, slug] of chapter.scenes.entries()) {
            const scene = fixture.scenes.find((candidate) => candidate.id === slug);
            if (!scene) throw new Error(`Fixture scene ${slug} is missing.`);
            const pov = scene.povEntryId
              ? (fixture.codexEntries.find((entry) => entry.id === scene.povEntryId)?.name ?? "")
              : "";
            await client.query(
              `INSERT INTO "Scene" ("id", "workspaceId", "novelId", "chapterId", "rank", "title",
                 "summary", "povCharacter", "aiExcluded", "createdAt", "updatedAt")
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
              [
                demoId(workspaceId, scene.id),
                workspaceId,
                id,
                chapterId,
                sceneRanks[i],
                scene.title,
                scene.summary,
                pov,
                scene.aiExcluded,
                now,
              ],
            );
            if (scene.prose.trim()) {
              const doc = {
                type: "doc",
                content: scene.prose
                  .split(/\n+/)
                  .filter((line) => line.trim())
                  .map((line) => ({ type: "paragraph", content: [{ type: "text", text: line }] })),
              };
              await client.query(
                `INSERT INTO "SceneContent" ("sceneId", "workspaceId", "novelId", "doc", "schemaVersion",
                   "version", "wordCount", "createdAt", "updatedAt")
                 VALUES ($1, $2, $3, $4, 1, 1, $5, $6, $6)`,
                [
                  demoId(workspaceId, scene.id),
                  workspaceId,
                  id,
                  JSON.stringify(doc),
                  docWordCount(doc),
                  now,
                ],
              );
            }
            scenesAdded += 1;
          }
        }
      }
    }

    await client.query("COMMIT");
    return { workspaceId, series: seriesAdded, novels: novelsAdded, scenes: scenesAdded };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
