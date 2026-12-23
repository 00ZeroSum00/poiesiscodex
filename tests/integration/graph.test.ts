import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as entryItem from "@/app/api/v1/codex/entries/[entryId]/route.ts";
import * as entryRelations from "@/app/api/v1/codex/entries/[entryId]/relations/route.ts";
import * as relationItem from "@/app/api/v1/codex/relations/[relationId]/route.ts";
import * as tagList from "@/app/api/v1/codex/tags/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as graphPlaces from "@/app/api/v1/novels/[novelId]/graph/places/route.ts";
import * as novelGraph from "@/app/api/v1/novels/[novelId]/graph/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import { db } from "@/server/db/client.ts";
import { NO_GRAPH_FILTERS, adjacency, filterGraph, type GraphDto } from "@/shared/graph/graph.ts";
import type { CodexType, EntryDto, RelationDto } from "@/shared/schemas/codex.ts";
import type { NovelDto, SeriesDto } from "@/shared/schemas/library.ts";
import {
  OTHER,
  OWNER,
  call,
  createOtherWorkspace,
  createOwner,
  makeRequest,
  resetDb,
  signIn,
} from "./helpers.ts";

// Knowledge graph (P14-07, ADR-130/131, EXN-005): the relations already entered between the
// entries a novel can see; nothing inferred; archived, trashed and other books' entries left
// out; the graph, its list and each entry's Relations tab agree, also after a change; reading
// it never writes. Synthetic names only.

let cookie = "";

beforeEach(async () => {
  await resetDb();
  await createOwner();
  cookie = await signIn(OWNER.email, OWNER.password);
});

afterAll(async () => {
  await db.$disconnect();
});

type Handler = Parameters<typeof call>[0];

function send(
  handler: Handler,
  path: string,
  params: Record<string, string>,
  body?: unknown,
  method?: string,
  as = cookie,
) {
  return call(
    handler,
    makeRequest(path, {
      ...(body === undefined ? {} : { body }),
      ...(method ? { method } : {}),
      ...(as ? { cookie: as } : {}),
    }),
    params,
  );
}

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

async function novel(title: string, seriesId?: string) {
  return ok<NovelDto>(
    send(novels.POST, "/api/v1/novels", {}, { title, ...(seriesId ? { seriesId } : {}) }),
    201,
  );
}

async function entry(
  novelId: string,
  name: string,
  type: CodexType = "character",
  scope?: "series",
) {
  return ok<EntryDto>(
    send(
      novelCodex.POST,
      `/api/v1/novels/${novelId}/codex`,
      { novelId },
      { type, name, ...(scope ? { scope } : {}) },
    ),
    201,
  );
}

const relate = (from: string, body: Record<string, unknown>) =>
  ok<RelationDto>(
    send(entryRelations.POST, `/api/v1/codex/entries/${from}/relations`, { entryId: from }, body),
    201,
  );

const relationsOf = (entryId: string) =>
  ok<RelationDto[]>(
    send(entryRelations.GET, `/api/v1/codex/entries/${entryId}/relations`, { entryId }),
  );

const graphOf = (novelId: string, as = cookie) =>
  send(novelGraph.GET, `/api/v1/novels/${novelId}/graph`, { novelId }, undefined, undefined, as);

/** A relation's wording as the entry's Relations tab shows it, from the tab's own data. */
function tabWording(r: RelationDto): string {
  // The family wording comes from the server, worded from this entry's side (ADR-138).
  if (r.familyLabel !== null) return [r.familyLabel, r.kind].filter(Boolean).join(" · ");
  return `${r.kind || "Related to"}${r.directional && r.direction === "in" ? " (from)" : ""}`;
}

/**
 * Proves the graph's list and each entry's Relations tab say the same thing: for every entry
 * shown, the same other entries with the same wording.
 */
async function expectAgreement(graph: GraphDto) {
  const view = filterGraph(graph, { ...NO_GRAPH_FILTERS, unlinked: true });
  const list = adjacency(view);
  for (const node of view.nodes) {
    const fromGraph = (list.get(node.id) ?? []).map((a) => `${a.label} → ${a.other.name}`).sort();
    const tab = (await relationsOf(node.id))
      .filter((r) => view.nodes.some((n) => n.id === r.other.id))
      .map((r) => `${tabWording(r)} → ${r.other.name}`)
      .sort();
    expect(fromGraph, node.name).toEqual(tab);
  }
}

describe("knowledge graph", () => {
  it("shows the relations between the entries a novel can see, and nothing else", async () => {
    const series = await ok<SeriesDto>(
      send(seriesList.POST, "/api/v1/series", {}, { title: "Tide books" }),
      201,
    );
    const one = await novel("Book one", series.id);
    const two = await novel("Book two", series.id);
    const ada = await entry(one.id, "Ada");
    const harbour = await entry(one.id, "Harbour", "location");
    const elder = await entry(one.id, "Elder", "character", "series");
    const bea = await entry(two.id, "Bea");
    const gone = await entry(one.id, "Gone");
    const shelved = await entry(one.id, "Shelved");
    await entry(one.id, "Loner");

    const lives = await relate(ada.id, { targetId: harbour.id, kind: "lives in" });
    await relate(ada.id, { targetId: elder.id, family: "child_biological" });
    // A series entry's family link to book two's entry: visible from book two only.
    await relate(bea.id, { targetId: elder.id, family: "child_other" });
    await relate(gone.id, { targetId: ada.id, kind: "rival of" });
    await relate(shelved.id, { targetId: ada.id, kind: "friend of" });
    await db.codexEntry.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    await db.codexEntry.update({ where: { id: shelved.id }, data: { archivedAt: new Date() } });

    const graph = await ok<GraphDto>(graphOf(one.id));
    expect(graph.nodes.map((n) => n.name)).toEqual(["Ada", "Elder", "Harbour", "Loner"]);
    expect(graph.nodes.find((n) => n.name === "Elder")?.scope).toBe("series");
    expect(graph.edges).toHaveLength(2);
    expect(graph.edges.find((e) => e.id === lives.id)).toEqual({
      id: lives.id,
      sourceId: ada.id,
      targetId: harbour.id,
      kind: "lives in",
      directional: true,
      family: "none",
      sourceWord: "neutral",
      targetWord: "neutral",
    });
    expect(graph.edges.find((e) => e.family !== "none")).toMatchObject({
      sourceId: elder.id,
      targetId: ada.id,
      family: "parent_biological",
      sourceWord: "neutral",
      targetWord: "neutral",
    });
    // Nothing of book two leaks into book one's graph.
    expect(JSON.stringify(graph)).not.toContain(bea.id);
    await expectAgreement(graph);

    const other = await ok<GraphDto>(graphOf(two.id));
    expect(other.nodes.map((n) => n.name)).toEqual(["Bea", "Elder"]);
    expect(other.edges).toEqual([
      expect.objectContaining({ sourceId: elder.id, targetId: bea.id, family: "parent_other" }),
    ]);
    await expectAgreement(other);
  });

  it("reflects a changed relation in the graph, its list and both entries", async () => {
    const book = await novel("Tidewater");
    const ada = await entry(book.id, "Ada");
    const ben = await entry(book.id, "Ben");
    const relation = await relate(ada.id, { targetId: ben.id, kind: "sister of" });
    await expectAgreement(await ok<GraphDto>(graphOf(book.id)));

    await ok(
      send(
        relationItem.PATCH,
        `/api/v1/codex/relations/${relation.id}`,
        { relationId: relation.id },
        { kind: "twin of", directional: false, expectedVersion: relation.version },
        "PATCH",
      ),
    );
    const changed = await ok<GraphDto>(graphOf(book.id));
    expect(changed.edges).toEqual([
      expect.objectContaining({ kind: "twin of", directional: false }),
    ]);
    const list = adjacency(filterGraph(changed, NO_GRAPH_FILTERS));
    expect(list.get(ben.id)?.map((a) => a.label)).toEqual(["twin of"]);
    await expectAgreement(changed);

    await ok(
      send(
        relationItem.DELETE,
        `/api/v1/codex/relations/${relation.id}`,
        { relationId: relation.id },
        { expectedVersion: relation.version + 1 },
        "DELETE",
      ),
      204,
    );
    const removed = await ok<GraphDto>(graphOf(book.id));
    expect(removed.edges).toEqual([]);
    expect(filterGraph(removed, NO_GRAPH_FILTERS).nodes).toEqual([]);
  });

  it("carries tags and is read-only", async () => {
    const book = await novel("Tidewater");
    const ada = await entry(book.id, "Ada");
    const tag = await ok<{ id: string; name: string }>(
      send(tagList.POST, "/api/v1/codex/tags", {}, { name: "Coast" }),
      201,
    );
    await ok(
      send(
        entryItem.PATCH,
        `/api/v1/codex/entries/${ada.id}`,
        { entryId: ada.id },
        { tagIds: [tag.id], expectedVersion: ada.version },
        "PATCH",
      ),
    );
    const audits = await db.auditEvent.count();
    const graph = await ok<GraphDto>(graphOf(book.id));
    expect(graph.tags).toEqual([{ id: tag.id, name: "Coast" }]);
    expect(graph.nodes[0]?.tagIds).toEqual([tag.id]);
    expect(await db.auditEvent.count()).toBe(audits);
  });

  it("needs a signed-in user who can read the novel", async () => {
    const book = await novel("Tidewater");
    expect((await graphOf(book.id, "")).status).toBe(401);
    await createOtherWorkspace();
    const stranger = await signIn(OTHER.email, OTHER.password);
    expect((await graphOf(book.id, stranger)).status).toBe(404);
    expect((await graphOf(crypto.randomUUID())).status).toBe(404);
    await db.novel.update({ where: { id: book.id }, data: { deletedAt: new Date() } });
    expect((await graphOf(book.id)).status).toBe(404);
  });
});

describe("graph places (P18-03, ADR-143)", () => {
  const place = (
    novelId: string,
    entryId: string,
    at: { x: number; y: number } | null,
    expectedVersion: number,
    as = cookie,
  ) =>
    send(
      graphPlaces.PUT,
      `/api/v1/novels/${novelId}/graph/places`,
      { novelId },
      { entryId, at, expectedVersion },
      "PUT",
      as,
    );
  const clear = (novelId: string, as = cookie) =>
    send(
      graphPlaces.DELETE,
      `/api/v1/novels/${novelId}/graph/places`,
      { novelId },
      undefined,
      "DELETE",
      as,
    );
  const placesOf = async (novelId: string) => (await ok<GraphDto>(graphOf(novelId))).places;

  it("keeps, moves and lets go of an entry, and Reset layout lets all go", async () => {
    const book = await novel("Tidewater");
    const other = await novel("Elsewhere");
    const ada = await entry(book.id, "Ada");
    const ben = await entry(book.id, "Ben");
    const zed = await entry(other.id, "Zed");
    expect(await placesOf(book.id)).toEqual([]);

    expect(await ok(place(book.id, ada.id, { x: 1.25, y: -3.5 }, 0))).toEqual({
      entryId: ada.id,
      version: 1,
    });
    expect(await ok(place(book.id, ada.id, { x: 2, y: 2 }, 1))).toMatchObject({ version: 2 });
    await ok(place(book.id, ben.id, { x: 0, y: 0 }, 0));
    await ok(place(other.id, zed.id, { x: 9, y: 9 }, 0));
    expect((await placesOf(book.id)).find((p) => p.entryId === ada.id)).toEqual({
      entryId: ada.id,
      x: 2,
      y: 2,
      version: 2,
    });

    expect(await ok(place(book.id, ada.id, null, 2))).toMatchObject({ version: 0 });
    // Letting go of what is not kept is what was asked for.
    expect(await ok(place(book.id, ada.id, null, 2))).toMatchObject({ version: 0 });
    expect((await placesOf(book.id)).map((p) => p.entryId)).toEqual([ben.id]);

    expect(await ok(clear(book.id))).toEqual({ removed: 1 });
    expect(await placesOf(book.id)).toEqual([]);
    expect(await placesOf(other.id)).toHaveLength(1);
  });

  it("never overwrites a place changed in another window", async () => {
    const book = await novel("Tidewater");
    const ada = await entry(book.id, "Ada");
    await ok(place(book.id, ada.id, { x: 1, y: 1 }, 0));
    await ok(place(book.id, ada.id, { x: 2, y: 2 }, 1));
    for (const [at, expected] of [
      [{ x: 5, y: 5 }, 0],
      [{ x: 5, y: 5 }, 1],
      [null, 1],
    ] as const) {
      const res = await place(book.id, ada.id, at, expected);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        error: { code: "version_conflict", details: { currentVersion: 2 } },
      });
    }
    expect(await placesOf(book.id)).toEqual([{ entryId: ada.id, x: 2, y: 2, version: 2 }]);
    // A place removed elsewhere is not brought back by an old window.
    await ok(clear(book.id));
    expect((await place(book.id, ada.id, { x: 5, y: 5 }, 2)).status).toBe(409);
  });

  it("gives a series entry its own place in each book", async () => {
    const series = await ok<SeriesDto>(
      send(seriesList.POST, "/api/v1/series", {}, { title: "Tide books" }),
      201,
    );
    const one = await novel("Book one", series.id);
    const two = await novel("Book two", series.id);
    const elder = await entry(one.id, "Elder", "character", "series");
    const ada = await entry(one.id, "Ada");
    await ok(place(one.id, elder.id, { x: 1, y: 1 }, 0));
    await ok(place(two.id, elder.id, { x: 7, y: 7 }, 0));
    expect((await placesOf(one.id))[0]).toMatchObject({ x: 1 });
    expect((await placesOf(two.id))[0]).toMatchObject({ x: 7 });
    expect((await place(two.id, ada.id, { x: 1, y: 1 }, 0)).status).toBe(404);
  });

  it("refuses strangers, trashed entries and places off the plane", async () => {
    const book = await novel("Tidewater");
    const ada = await entry(book.id, "Ada");
    expect((await place(book.id, ada.id, { x: 1, y: 1 }, 0, "")).status).toBe(401);
    await createOtherWorkspace();
    const stranger = await signIn(OTHER.email, OTHER.password);
    expect((await place(book.id, ada.id, { x: 1, y: 1 }, 0, stranger)).status).toBe(404);
    expect((await clear(book.id, stranger)).status).toBe(404);
    expect((await place(book.id, ada.id, { x: 10_001, y: 1 }, 0)).status).toBe(400);
    await db.codexEntry.update({ where: { id: ada.id }, data: { deletedAt: new Date() } });
    expect((await place(book.id, ada.id, { x: 1, y: 1 }, 0)).status).toBe(404);
    expect(await db.graphPlace.count()).toBe(0);
  });
});
