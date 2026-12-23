// Validates the synthetic fixture library: shape, referential integrity, scope rules and the
// internal consistency of its story-state expectations. The real resolver arrives in Phase 5
// (src/server/story-state); `referenceStoryState` below is a deliberately tiny test oracle used only
// to prove the fixture's expectations agree with the rules in ARCHITECTURE §4.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { fixtureSchema, type Fixture } from "../fixtures/schema.ts";

const raw: unknown = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../fixtures/synthetic-library.json"), "utf8"),
);
const fx: Fixture = fixtureSchema.parse(raw);

const novelById = new Map(fx.novels.map((n) => [n.id, n]));
const entryById = new Map(fx.codexEntries.map((e) => [e.id, e]));
const sceneById = new Map(fx.scenes.map((s) => [s.id, s]));

/** Scene id → novel id, in reading order within each novel. */
const sceneNovel = new Map<string, string>();
const sceneOrderInNovel = new Map<string, number>();
for (const novel of fx.novels) {
  let i = 0;
  for (const act of novel.acts)
    for (const chapter of act.chapters)
      for (const sceneId of chapter.scenes) {
        sceneNovel.set(sceneId, novel.id);
        sceneOrderInNovel.set(sceneId, i++);
      }
}

function seriesPosition(novelId: string): number {
  const novel = novelById.get(novelId);
  if (!novel?.seriesId) return 0;
  const series = fx.series.find((s) => s.id === novel.seriesId);
  return (series?.novels.indexOf(novelId) ?? -1) + 1;
}

/** Story order key: series reading position, then position within the novel. */
function storyOrder(sceneId: string): [number, number] {
  const novelId = sceneNovel.get(sceneId);
  if (novelId === undefined) throw new Error(`scene ${sceneId} not placed in any chapter`);
  return [seriesPosition(novelId), sceneOrderInNovel.get(sceneId) ?? -1];
}

function compareOrder(a: [number, number], b: [number, number]): number {
  return a[0] - b[0] || a[1] - b[1];
}

/** Entry visible from a novel: scoped to that novel, or to the novel's series. */
function entryVisibleFromNovel(entryId: string, novelId: string): boolean {
  const entry = entryById.get(entryId);
  const novel = novelById.get(novelId);
  if (!entry || !novel) return false;
  return "novelId" in entry.scope
    ? entry.scope.novelId === novelId
    : novel.seriesId !== null && entry.scope.seriesId === novel.seriesId;
}

function referenceStoryState(entryId: string, targetSceneId: string): string {
  const entry = entryById.get(entryId);
  if (!entry) throw new Error(`unknown entry ${entryId}`);
  const target = storyOrder(targetSceneId);
  const applicable = fx.progressions
    .filter((p) => p.entryId === entryId && compareOrder(storyOrder(p.anchorSceneId), target) <= 0)
    .sort(
      (a, b) =>
        compareOrder(storyOrder(a.anchorSceneId), storyOrder(b.anchorSceneId)) ||
        a.sequence - b.sequence,
    );
  return applicable.reduce(
    (state, p) => (p.operation === "replace" ? p.value : `${state}\n${p.value}`),
    entry.description,
  );
}

describe("synthetic fixture library", () => {
  it("has globally unique ids", () => {
    const ids = [
      ...fx.series.map((s) => s.id),
      ...fx.novels.map((n) => n.id),
      ...fx.novels.flatMap((n) => n.acts.flatMap((a) => [a.id, ...a.chapters.map((c) => c.id)])),
      ...fx.scenes.map((s) => s.id),
      ...fx.codexEntries.map((e) => e.id),
      ...fx.progressions.map((p) => p.id),
      ...fx.snippets.map((s) => s.id),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("places every scene in exactly one chapter, and every placed scene exists", () => {
    const placed = fx.novels.flatMap((n) =>
      n.acts.flatMap((a) => a.chapters.flatMap((c) => c.scenes)),
    );
    expect(new Set(placed).size).toBe(placed.length);
    expect([...placed].sort()).toEqual(fx.scenes.map((s) => s.id).sort());
  });

  it("keeps series membership and novel.seriesId in agreement", () => {
    for (const series of fx.series)
      for (const novelId of series.novels) expect(novelById.get(novelId)?.seriesId).toBe(series.id);
    for (const novel of fx.novels.filter((n) => n.seriesId !== null))
      expect(fx.series.find((s) => s.id === novel.seriesId)?.novels).toContain(novel.id);
  });

  it("covers the Phase 0 shape: a two-book series, a standalone and an unrelated novel sharing a character name", () => {
    expect(fx.series[0]?.novels).toHaveLength(2);
    const standalone = fx.novels.filter((n) => n.seriesId === null);
    expect(standalone.length).toBeGreaterThanOrEqual(2);
    const miraNovels = fx.codexEntries.filter(
      (e) => e.name.split(" ")[0] === "Mira" || e.aliases.includes("Mira"),
    );
    expect(new Set(miraNovels.map((e) => JSON.stringify(e.scope))).size).toBeGreaterThan(1);
    expect(novelById.get("tidewater-oath")?.acts).toHaveLength(3);
  });

  it("only references codex entries that are in scope for the scene's novel", () => {
    for (const scene of fx.scenes) {
      const novelId = sceneNovel.get(scene.id) ?? "";
      if (scene.povEntryId !== null)
        expect(entryVisibleFromNovel(scene.povEntryId, novelId), scene.id).toBe(true);
    }
    for (const ref of fx.sceneReferences)
      expect(
        entryVisibleFromNovel(ref.entryId, sceneNovel.get(ref.sceneId) ?? ""),
        ref.sceneId,
      ).toBe(true);
    for (const p of fx.progressions) {
      expect(sceneById.has(p.anchorSceneId)).toBe(true);
      expect(entryVisibleFromNovel(p.entryId, sceneNovel.get(p.anchorSceneId) ?? ""), p.id).toBe(
        true,
      );
    }
  });

  it("scopes every entry and snippet to an existing novel or series", () => {
    const seriesIds = new Set(fx.series.map((s) => s.id));
    for (const item of [...fx.codexEntries, ...fx.snippets]) {
      if ("novelId" in item.scope) expect(novelById.has(item.scope.novelId), item.id).toBe(true);
      else expect(seriesIds.has(item.scope.seriesId), item.id).toBe(true);
    }
  });

  it("has story-state expectations that follow series order with inclusive anchors", () => {
    for (const exp of fx.expectations.storyStateAtScene)
      expect(referenceStoryState(exp.entryId, exp.sceneId), `${exp.entryId}@${exp.sceneId}`).toBe(
        exp.description,
      );
  });

  it("never lets a later-book progression appear in an earlier book", () => {
    for (const scene of fx.scenes.filter((s) => sceneNovel.get(s.id) === "tidewater-oath"))
      expect(referenceStoryState("mira-vell", scene.id)).not.toContain("LATER-BOOK-MARKER");
  });

  it("declares exactly the aliases that are ambiguous within one visible scope", () => {
    const ambiguous = new Set<string>();
    for (const novel of fx.novels) {
      const owners = new Map<string, Set<string>>();
      for (const entry of fx.codexEntries.filter((e) => entryVisibleFromNovel(e.id, novel.id)))
        for (const alias of [entry.name, ...entry.aliases]) {
          const key = alias.normalize("NFC").toLocaleLowerCase("en");
          owners.set(key, (owners.get(key) ?? new Set()).add(entry.id));
        }
      for (const [alias, set] of owners) if (set.size > 1) ambiguous.add(alias);
    }
    expect([...ambiguous].sort()).toEqual(
      fx.expectations.ambiguousAliases.map((a) => a.toLocaleLowerCase("en")).sort(),
    );
  });

  it("contains each leak-detection marker exactly where the fixture says it lives", () => {
    const corpus = JSON.stringify({
      scenes: fx.scenes,
      entries: fx.codexEntries,
      progressions: fx.progressions,
      snippets: fx.snippets,
    });
    for (const { marker } of fx.expectations.markersNeverInSceneLocalContextBefore)
      expect(corpus).toContain(marker);
    expect(fx.scenes.find((s) => s.prose.includes("EXCLUDED-SCENE-MARKER"))?.aiExcluded).toBe(true);
    expect(
      fx.codexEntries.find((e) => e.description.includes("HIDDEN-ENTRY-MARKER"))?.aiVisibility,
    ).toBe("never");
    expect(fx.snippets.find((s) => s.body.includes("ARCHIVED-SNIPPET-MARKER"))?.archived).toBe(
      true,
    );
  });
});
