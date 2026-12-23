import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as entryItem from "@/app/api/v1/codex/entries/[entryId]/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelSnippets from "@/app/api/v1/novels/[novelId]/snippets/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as sceneContent from "@/app/api/v1/scenes/[sceneId]/content/route.ts";
import * as searchRoute from "@/app/api/v1/search/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import { db } from "@/server/db/client.ts";
import { backfillSearchText } from "@/server/services/search/backfill.ts";
import { countOccurrences, excerptOf, likePattern } from "@/server/services/search/search.ts";
import type { DocJson } from "@/shared/editor/schema.ts";
import type { EntryDto } from "@/shared/schemas/codex.ts";
import type { NovelDto, SeriesDto } from "@/shared/schemas/library.ts";
import type { SearchResultDto } from "@/shared/schemas/search.ts";
import type { ActDto, ChapterDto, SceneDto } from "@/shared/schemas/structure.ts";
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

// Search (PLN-012, UI-009, ADR-073).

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

function send(handler: Handler, path: string, params: Record<string, string>, body?: unknown) {
  return call(
    handler,
    makeRequest(path, {
      ...(body === undefined ? {} : { body }),
      ...(body !== undefined && path.endsWith("/content") ? { method: "PUT" } : {}),
      cookie,
    }),
    params,
  );
}

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (await res.json()) as T;
}

const p = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...content: unknown[]): DocJson => ({ type: "doc", content });

async function novel(title: string, seriesId?: string) {
  return ok<NovelDto>(
    send(novels.POST, "/api/v1/novels", {}, { title, ...(seriesId ? { seriesId } : {}) }),
    201,
  );
}

async function scene(novelId: string, title: string, text: string, summary = "") {
  const act = await ok<ActDto>(
    send(novelActs.POST, `/api/v1/novels/${novelId}/acts`, { novelId }, { title: "One" }),
    201,
  );
  const chapter = await ok<ChapterDto>(
    send(
      actChapters.POST,
      `/api/v1/acts/${act.id}/chapters`,
      { actId: act.id },
      { title: "Tides" },
    ),
    201,
  );
  const created = await ok<SceneDto>(
    send(
      chapterScenes.POST,
      `/api/v1/chapters/${chapter.id}/scenes`,
      { chapterId: chapter.id },
      { title, summary },
    ),
    201,
  );
  await ok(
    send(
      sceneContent.PUT,
      `/api/v1/scenes/${created.id}/content`,
      { sceneId: created.id },
      { expectedVersion: 0, clientId: "tab-search01", schemaVersion: 1, doc: doc(p(text)) },
    ),
  );
  return created;
}

async function entry(novelId: string, body: Record<string, unknown>) {
  return ok<EntryDto>(
    send(novelCodex.POST, `/api/v1/novels/${novelId}/codex`, { novelId }, body),
    201,
  );
}

function find(q: string, scope: string, extra = "", as = cookie) {
  return call(
    searchRoute.GET,
    makeRequest(`/api/v1/search?q=${encodeURIComponent(q)}&scope=${scope}${extra}`, {
      cookie: as,
    }),
  );
}

async function results(q: string, scope: string, extra = "") {
  return ok<SearchResultDto>(find(q, scope, extra));
}

describe("search helpers", () => {
  it("escapes LIKE wildcards and cuts excerpts around the match", () => {
    expect(likePattern("50%_off\\")).toBe("50\\%\\_off\\\\");
    const excerpt = excerptOf(
      "The lighthouse keeper climbed the stair.  Mira waited by the Lantern, counting waves until dawn.",
      "lantern",
    );
    expect(excerpt?.match).toBe("Lantern");
    expect(`${excerpt?.before ?? ""}${excerpt?.match ?? ""}${excerpt?.after ?? ""}`).toContain(
      "Mira waited by the Lantern",
    );
    expect(excerptOf("nothing here", "lantern")).toBeNull();
    expect(countOccurrences("aa aa aa", "aa")).toBe(3);
  });
});

describe("search API (PLN-012, ADR-073)", () => {
  it("finds prose, titles, summaries, Codex, snippets and library items, case-insensitively", async () => {
    const series = await ok<SeriesDto>(
      send(seriesList.POST, "/api/v1/series", {}, { title: "Lantern Coast" }),
      201,
    );
    const a = await novel("Tidewater Oath", series.id);
    const b = await novel("Saltmarsh Crown", series.id);
    const solo = await novel("Lantern Alone");
    const s1 = await scene(a.id, "Arrival", "Mira lit the LANTERN twice; the lantern smoked.");
    await scene(a.id, "The Lantern Room", "Quiet.");
    await scene(b.id, "Storm", "Nothing.", "A lantern breaks.");
    await scene(solo.id, "Elsewhere", "The lantern of another book.");
    await entry(a.id, {
      type: "item",
      name: "Brass Lantern",
      scope: "series",
    });
    const keeper = await entry(b.id, { type: "character", name: "Keeper" });
    await ok(
      call(
        entryItem.PATCH,
        makeRequest(`/api/v1/codex/entries/${keeper.id}`, {
          method: "PATCH",
          body: { expectedVersion: keeper.version, description: doc(p("Tends the lantern.")) },
          cookie,
        }),
        { entryId: keeper.id },
      ),
    );
    await ok(
      send(
        novelSnippets.POST,
        `/api/v1/novels/${a.id}/snippets`,
        { novelId: a.id },
        { title: "Light notes", doc: doc(p("Lantern oil costs more in winter.")) },
      ),
      201,
    );

    const inA = await results("Lantern", "novel", `&novelId=${a.id}`);
    expect(inA.scenes.map((hit) => [hit.title, hit.field])).toEqual([
      ["Arrival", "prose"],
      ["The Lantern Room", "title"],
    ]);
    const prose = inA.scenes[0];
    expect(prose?.id).toBe(s1.id);
    expect(prose?.occurrences).toBe(2);
    expect(prose?.excerpt?.match).toBe("LANTERN");
    // The series entry is visible from book one and opens there; book two's own entry is not.
    expect(inA.entries.map((hit) => [hit.name, hit.scope, hit.novelId])).toEqual([
      ["Brass Lantern", "series", a.id],
    ]);
    expect(inA.snippets.map((hit) => hit.title)).toEqual(["Light notes"]);
    expect(inA.novels).toEqual([]);

    const inSeries = await results("lantern", "series", `&seriesId=${series.id}`);
    expect(inSeries.scenes.map((hit) => hit.title).sort()).toEqual([
      "Arrival",
      "Storm",
      "The Lantern Room",
    ]);
    expect(inSeries.scenes.find((hit) => hit.title === "Storm")?.field).toBe("summary");
    expect(inSeries.entries.map((hit) => hit.name)).toEqual(["Brass Lantern", "Keeper"]);
    expect(inSeries.entries.find((hit) => hit.name === "Keeper")?.excerpt?.match).toBe("lantern");

    const everywhere = await results("lantern", "library");
    expect(everywhere.scenes).toHaveLength(4);
    expect(everywhere.novels.map((hit) => hit.title)).toEqual(["Lantern Alone"]);
    expect(everywhere.series.map((hit) => [hit.title, hit.books])).toEqual([["Lantern Coast", 2]]);
    // A series entry found from the library opens in the series' first book.
    expect(everywhere.entries.find((hit) => hit.name === "Brass Lantern")?.novelId).toBe(a.id);
  });

  it("treats the query as text: wildcards match only themselves", async () => {
    const solo = await novel("Percent");
    await scene(solo.id, "Sale", "Everything is 50% off today.");
    await scene(solo.id, "Other", "Fifty percent of nothing, 500 off.");
    await scene(solo.id, "Snake", "a_b and axb");
    expect((await results("50%", "library")).scenes.map((hit) => hit.title)).toEqual(["Sale"]);
    const underscore = await results("a_b", "library");
    expect(underscore.scenes.map((hit) => hit.excerpt?.match)).toEqual(["a_b"]);
    expect((await results("%%", "library")).scenes).toEqual([]);
  });

  it("never searches the trash, marks archived items and stays inside the workspace", async () => {
    const kept = await novel("Kept Book");
    const gone = await novel("Gone Book");
    const keptScene = await scene(kept.id, "Kept", "harbor bell");
    await scene(gone.id, "Gone", "harbor bell");
    const gull = await entry(kept.id, { type: "character", name: "Harbor Gull" });
    await db.novel.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    await db.scene.update({ where: { id: keptScene.id }, data: { archivedAt: new Date() } });
    await db.codexEntry.update({ where: { id: gull.id }, data: { deletedAt: new Date() } });

    const found = await results("harbor", "library");
    expect(found.scenes.map((hit) => [hit.title, hit.archived])).toEqual([["Kept", true]]);
    expect(found.entries).toEqual([]);
    expect(found.novels).toEqual([]);
    await ok(find("harbor", "novel", `&novelId=${gone.id}`), 404);

    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    const theirs = await ok<SearchResultDto>(find("harbor", "library", "", other));
    expect(theirs.scenes).toEqual([]);
    expect((await find("harbor", "novel", `&novelId=${kept.id}`, other)).status).toBe(404);
  });

  it("validates the query and needs a session", async () => {
    expect((await find("a", "library")).status).toBe(400);
    expect((await find("harbor", "novel")).status).toBe(400);
    const anonymous = await call(searchRoute.GET, makeRequest("/api/v1/search?q=harbor"));
    expect(anonymous.status).toBe(401);
  });

  it("finds scenes saved before search existed once the backfill has run", async () => {
    const solo = await novel("Old Book");
    const old = await scene(solo.id, "Old", "an ancient compass");
    await db.sceneContent.update({ where: { sceneId: old.id }, data: { searchText: null } });
    expect((await results("compass", "library")).scenes).toEqual([]);
    expect(await backfillSearchText(db)).toBe(1);
    expect((await results("compass", "library")).scenes.map((hit) => hit.title)).toEqual(["Old"]);
  });
});
