import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GET as getStructure } from "@/app/api/v1/novels/[novelId]/structure/route.ts";
import { GET as listNovels } from "@/app/api/v1/novels/route.ts";
import { db } from "@/server/db/client.ts";
import type { NovelDto, Page } from "@/shared/schemas/library.ts";
import type { StructureDto } from "@/shared/schemas/structure.ts";
import { demoId, loadFixture, seedDemo } from "../../scripts/lib/demo-seed.ts";
import { OWNER, call, createOwner, makeRequest, resetDb, signIn } from "./helpers.ts";

// `pnpm seed:demo` (P2-10) against the disposable test database only.

const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await client.end();
  await db.$disconnect();
});

const fixture = loadFixture();
const TOTAL_NOVELS = fixture.novels.length;
const TOTAL_SCENES = fixture.novels.flatMap((novel) =>
  novel.acts.flatMap((act) => act.chapters.flatMap((c) => c.scenes)),
).length;

describe("demo seed", () => {
  it("refuses to run before the owner account exists", async () => {
    await expect(seedDemo(client)).rejects.toThrow(/No owner account/);
    expect(await db.novel.count()).toBe(0);
  });

  it("adds the demo library once; running again adds nothing", async () => {
    const { workspaceId } = await createOwner();
    expect(await seedDemo(client)).toEqual({
      workspaceId,
      series: fixture.series.length,
      novels: TOTAL_NOVELS,
      scenes: TOTAL_SCENES,
    });
    expect(await seedDemo(client)).toEqual({ workspaceId, series: 0, novels: 0, scenes: 0 });
    expect(await db.scene.count()).toBe(TOTAL_SCENES);
    expect(await db.novel.count()).toBe(TOTAL_NOVELS);

    // It's ordinary data: the API lists it, in the fixture's reading order.
    const cookie = await signIn(OWNER.email, OWNER.password);
    const page = (await (
      await call(listNovels, makeRequest("/api/v1/novels?limit=200", { cookie }))
    ).json()) as Page<NovelDto>;
    expect(page.items).toHaveLength(TOTAL_NOVELS);
    const book2 = page.items.find((novel) => novel.title === "The Lantern Tithe");
    expect(book2).toMatchObject({
      series: { title: "The Salt Ledger", position: 2, total: 2 },
      defaultPov: "third_limited",
      defaultTense: "past",
    });
  });

  it("keeps the user's own novels and restores only missing demo items", async () => {
    const { workspaceId } = await createOwner();
    await seedDemo(client);
    // Remove one demo novel the way permanent deletion does: its outline first.
    const gone = demoId(workspaceId, "glass-harbor");
    await db.sceneContent.deleteMany({ where: { novelId: gone } });
    await db.scene.deleteMany({ where: { novelId: gone } });
    await db.chapter.deleteMany({ where: { novelId: gone } });
    await db.act.deleteMany({ where: { novelId: gone } });
    await db.novel.delete({ where: { id: gone } });
    const mine = await db.novel.findFirstOrThrow({
      where: { id: demoId(workspaceId, "tidewater-oath") },
    });
    await db.novel.update({ where: { id: mine.id }, data: { title: "My own retitled draft" } });

    expect(await seedDemo(client)).toMatchObject({ series: 0, novels: 1 });
    // The restored novel's outline came back; the others' outlines were left alone.
    expect(await db.scene.count()).toBe(TOTAL_SCENES);
    expect((await db.novel.findUniqueOrThrow({ where: { id: mine.id } })).title).toBe(
      "My own retitled draft",
    );
    const ranks = await db.novel.findMany({ select: { libraryRank: true } });
    expect(new Set(ranks.map((row) => row.libraryRank)).size).toBe(ranks.length);
  });

  it("gives each demo novel its outline, readable through the structure API", async () => {
    const { workspaceId } = await createOwner();
    await seedDemo(client);
    const cookie = await signIn(OWNER.email, OWNER.password);
    const novel = fixture.novels.find((candidate) => candidate.id === "tidewater-oath");
    if (!novel) throw new Error("fixture novel missing");
    const response = await call(
      getStructure,
      makeRequest(`/api/v1/novels/${demoId(workspaceId, novel.id)}/structure`, { cookie }),
      { novelId: demoId(workspaceId, novel.id) },
    );
    const structure = (await response.json()) as StructureDto;
    expect(structure.acts.map((act) => act.title)).toEqual(novel.acts.map((act) => act.title));
    expect(structure.acts.map((act) => act.chapters.map((c) => c.scenes.map((s) => s.id)))).toEqual(
      novel.acts.map((act) =>
        act.chapters.map((c) => c.scenes.map((slug) => demoId(workspaceId, slug))),
      ),
    );
    const first = structure.acts[0]?.chapters[0]?.scenes[0];
    expect(first).toMatchObject({ title: "Night watch", povCharacter: "Mira Vell" });
    // The fixture prose is the scene's first saved version, counted like any other.
    expect(first?.wordCount).toBe(15);
    const stored = await db.sceneContent.findUniqueOrThrow({ where: { sceneId: first?.id ?? "" } });
    expect(stored).toMatchObject({ version: 1, schemaVersion: 1, wordCount: 15 });
    expect(JSON.stringify(stored.doc)).toContain("Mira Vell kept the night watch");
  });
});
