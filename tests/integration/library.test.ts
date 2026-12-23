import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as novelRoute from "@/app/api/v1/novels/[novelId]/route.ts";
import { POST as novelLifecycle } from "@/app/api/v1/novels/[novelId]/lifecycle/route.ts";
import { POST as novelMove } from "@/app/api/v1/novels/[novelId]/move/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as seriesItem from "@/app/api/v1/series/[seriesId]/route.ts";
import { POST as seriesLifecycle } from "@/app/api/v1/series/[seriesId]/lifecycle/route.ts";
import { POST as seriesOrder } from "@/app/api/v1/series/[seriesId]/order/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import { db } from "@/server/db/client.ts";
import type { NovelDto, Page, SeriesDto } from "@/shared/schemas/library.ts";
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

// Library services through the real route handlers and a real PostgreSQL database
// (LIB-001, LIB-003, LIB-006, LIB-007, FND-009, FND-019, FND-020). Synthetic data only.

let cookie = "";
let workspaceId = "";

beforeEach(async () => {
  await resetDb();
  ({ workspaceId } = await createOwner());
  cookie = await signIn(OWNER.email, OWNER.password);
});

afterAll(async () => {
  await db.$disconnect();
});

interface Envelope {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

async function createNovel(body: Record<string, unknown>, as = cookie): Promise<NovelDto> {
  const response = await call(novels.POST, makeRequest("/api/v1/novels", { body, cookie: as }));
  expect(response.status).toBe(201);
  return (await response.json()) as NovelDto;
}

async function createSeries(title: string, as = cookie): Promise<SeriesDto> {
  const response = await call(
    seriesList.POST,
    makeRequest("/api/v1/series", { body: { title }, cookie: as }),
  );
  expect(response.status).toBe(201);
  return (await response.json()) as SeriesDto;
}

async function listNovels(query = "", as = cookie): Promise<Page<NovelDto>> {
  const response = await call(novels.GET, makeRequest(`/api/v1/novels${query}`, { cookie: as }));
  expect(response.status).toBe(200);
  return (await response.json()) as Page<NovelDto>;
}

function patchNovel(id: string, body: Record<string, unknown>, as = cookie) {
  return call(
    novelRoute.PATCH,
    makeRequest(`/api/v1/novels/${id}`, { method: "PATCH", body, cookie: as }),
    { novelId: id },
  );
}

function lifecycle(id: string, body: Record<string, unknown>) {
  return call(novelLifecycle, makeRequest(`/api/v1/novels/${id}/lifecycle`, { body, cookie }), {
    novelId: id,
  });
}

async function getNovel(id: string, as = cookie) {
  return call(novelRoute.GET, makeRequest(`/api/v1/novels/${id}`, { cookie: as }), { novelId: id });
}

async function getSeries(id: string): Promise<SeriesDto> {
  const response = await call(seriesItem.GET, makeRequest(`/api/v1/series/${id}`, { cookie }), {
    seriesId: id,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as SeriesDto;
}

describe("novels (LIB-001, LIB-006)", () => {
  it("rejects unauthenticated list and create", async () => {
    expect((await call(novels.GET, makeRequest("/api/v1/novels"))).status).toBe(401);
    const create = await call(novels.POST, makeRequest("/api/v1/novels", { body: { title: "X" } }));
    expect(create.status).toBe(401);
  });

  it("creates a novel with defaults, newest first in manual order", async () => {
    const first = await createNovel({ title: "The Lantern Archive" });
    expect(first).toMatchObject({
      title: "The Lantern Archive",
      authorName: OWNER.name,
      status: "planning",
      language: "en",
      series: null,
      cover: null,
      version: 1,
    });
    await createNovel({ title: "Salt and Signal" });
    const page = await listNovels();
    expect(page.items.map((novel) => novel.title)).toEqual([
      "Salt and Signal",
      "The Lantern Archive",
    ]);
  });

  it("validates input: blank title, long title, bad language, unknown fields", async () => {
    for (const body of [
      { title: "   " },
      { title: "x".repeat(201) },
      { title: "Ok", language: "not a language" },
      { title: "Ok", workspaceId },
    ]) {
      const response = await call(novels.POST, makeRequest("/api/v1/novels", { body, cookie }));
      expect(response.status, JSON.stringify(body)).toBe(400);
    }
  });

  it("updates narrative defaults and metadata with optimistic concurrency", async () => {
    const novel = await createNovel({ title: "Tidewright" });
    const ok = await patchNovel(novel.id, {
      expectedVersion: 1,
      defaultPov: "third_limited",
      defaultTense: "past",
      penName: "R. Ashdown",
      status: "drafting",
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({
      defaultPov: "third_limited",
      defaultTense: "past",
      penName: "R. Ashdown",
      status: "drafting",
      version: 2,
    });

    const stale = await patchNovel(novel.id, { expectedVersion: 1, title: "Overwritten?" });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as Envelope).error.details).toMatchObject({ currentVersion: 2 });
    const current = (await (await getNovel(novel.id)).json()) as NovelDto;
    expect(current.title).toBe("Tidewright");
  });

  it("an unchanged update is a no-op that keeps the version", async () => {
    const novel = await createNovel({ title: "Stillwater" });
    const response = await patchNovel(novel.id, { expectedVersion: 1, title: "Stillwater" });
    expect(((await response.json()) as NovelDto).version).toBe(1);
  });

  it("an id that is not a UUID is a 404, not a server error", async () => {
    const response = await call(novelRoute.GET, makeRequest("/api/v1/novels/nope", { cookie }), {
      novelId: "nope",
    });
    expect(response.status).toBe(404);
  });
});

describe("idempotent create (MP§7)", () => {
  function post(body: Record<string, unknown>, key: string) {
    return call(
      novels.POST,
      makeRequest("/api/v1/novels", { body, cookie, headers: { "idempotency-key": key } }),
    );
  }

  it("a repeated key returns the first result and creates nothing new", async () => {
    const first = await post({ title: "Once Only" }, "create-once-0001");
    const second = await post({ title: "Once Only" }, "create-once-0001");
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers.get("idempotency-replayed")).toBe("true");
    expect(((await second.json()) as NovelDto).id).toBe(((await first.json()) as NovelDto).id);
    expect(await db.novel.count()).toBe(1);
  });

  it("the same key with a different body is refused", async () => {
    await post({ title: "First" }, "create-once-0002");
    const reused = await post({ title: "Second" }, "create-once-0002");
    expect(reused.status).toBe(409);
    expect(((await reused.json()) as Envelope).error.details).toMatchObject({
      reason: "idempotency_key_reused",
    });
  });

  it("a failed request releases its key", async () => {
    expect((await post({ title: " " }, "create-once-0003")).status).toBe(400);
    expect((await post({ title: "Now valid" }, "create-once-0003")).status).toBe(201);
  });
});

describe("series membership and reading order (LIB-003)", () => {
  it("books join at the end, show their position, and can be reordered", async () => {
    const series = await createSeries("The Ember Crowns");
    const one = await createNovel({ title: "Kindling", seriesId: series.id });
    const two = await createNovel({ title: "Wildfire", seriesId: series.id });
    const three = await createNovel({ title: "Ashfall" });
    const joined = await patchNovel(three.id, { expectedVersion: 1, seriesId: series.id });
    expect(((await joined.json()) as NovelDto).series).toMatchObject({ position: 3, total: 3 });

    let current = await getSeries(series.id);
    expect(current.books.map((book) => book.title)).toEqual(["Kindling", "Wildfire", "Ashfall"]);

    const reorder = await call(
      seriesOrder,
      makeRequest(`/api/v1/series/${series.id}/order`, {
        body: { expectedVersion: current.version, novelIds: [three.id, one.id, two.id] },
        cookie,
      }),
      { seriesId: series.id },
    );
    expect(reorder.status).toBe(200);
    current = (await reorder.json()) as SeriesDto;
    expect(current.books.map((book) => [book.title, book.position])).toEqual([
      ["Ashfall", 1],
      ["Kindling", 2],
      ["Wildfire", 3],
    ]);

    // Stale version and incomplete lists are refused without changing anything.
    const stale = await call(
      seriesOrder,
      makeRequest(`/api/v1/series/${series.id}/order`, {
        body: { expectedVersion: 1, novelIds: [one.id, two.id, three.id] },
        cookie,
      }),
      { seriesId: series.id },
    );
    expect(stale.status).toBe(409);
    const partial = await call(
      seriesOrder,
      makeRequest(`/api/v1/series/${series.id}/order`, {
        body: { expectedVersion: current.version, novelIds: [one.id, two.id] },
        cookie,
      }),
      { seriesId: series.id },
    );
    expect(partial.status).toBe(400);
    expect((await getSeries(series.id)).books.map((book) => book.title)).toEqual([
      "Ashfall",
      "Kindling",
      "Wildfire",
    ]);
  });

  it("leaving a series renumbers the remaining books", async () => {
    const series = await createSeries("Glasswing");
    const one = await createNovel({ title: "Pane", seriesId: series.id });
    const two = await createNovel({ title: "Prism", seriesId: series.id });
    const left = await patchNovel(one.id, { expectedVersion: 1, seriesId: null });
    expect(((await left.json()) as NovelDto).series).toBeNull();
    const after = (await (await getNovel(two.id)).json()) as NovelDto;
    expect(after.series).toMatchObject({ position: 1, total: 1 });
  });

  it("many reorders keep ranks short and unique", async () => {
    const series = await createSeries("Long Haul");
    const ids: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      ids.push(
        (await createNovel({ title: `Volume ${String(index + 1)}`, seriesId: series.id })).id,
      );
    }
    let version = (await getSeries(series.id)).version;
    for (let round = 0; round < 25; round += 1) {
      const order = [...ids.slice(1), ids[0] ?? ""];
      ids.splice(0, ids.length, ...order);
      const response = await call(
        seriesOrder,
        makeRequest(`/api/v1/series/${series.id}/order`, {
          body: { expectedVersion: version, novelIds: ids },
          cookie,
        }),
        { seriesId: series.id },
      );
      version = ((await response.json()) as SeriesDto).version;
    }
    const ranks = await db.novel.findMany({
      where: { seriesId: series.id },
      select: { seriesRank: true },
    });
    expect(Math.max(...ranks.map((row) => row.seriesRank?.length ?? 0))).toBeLessThanOrEqual(4);
    expect((await getSeries(series.id)).books.map((book) => book.id)).toEqual(ids);
  });
});

describe("book numbers in a series (P17-02, LIB-015, ADR-137)", () => {
  async function seriesOf(titles: string[]) {
    const series = await createSeries("The Salt Years");
    const books: NovelDto[] = [];
    for (const title of titles) books.push(await createNovel({ title, seriesId: series.id }));
    return { series, books };
  }
  async function setNumber(book: NovelDto, value: number | null) {
    const current = (await (await getNovel(book.id)).json()) as NovelDto;
    return patchNovel(book.id, { expectedVersion: current.version, seriesNumber: value });
  }

  it("sets, shows and clears a book number; the reading order stays the same", async () => {
    const { series, books } = await seriesOf(["Brine", "Tidewrack", "Saltmarsh"]);
    const [one, two, three] = books as [NovelDto, NovelDto, NovelDto];
    const prequel = await setNumber(three, 0);
    expect(prequel.status).toBe(200);
    expect(((await prequel.json()) as NovelDto).series).toMatchObject({
      position: 3,
      total: 3,
      number: 0,
    });
    expect((await setNumber(two, 1.5)).status).toBe(200);
    const shown = await getSeries(series.id);
    expect(shown.books.map((b) => [b.title, b.position, b.number])).toEqual([
      ["Brine", 1, null],
      ["Tidewrack", 2, 1.5],
      ["Saltmarsh", 3, 0],
    ]);
    const listed = (await listNovels()).items.find((n) => n.id === two.id);
    expect(listed?.series?.number).toBe(1.5);
    // Two decimals at most, stored exactly; empty (null) goes back to the position.
    expect((await setNumber(one, 12.25)).status).toBe(200);
    expect(((await (await getNovel(one.id)).json()) as NovelDto).series?.number).toBe(12.25);
    const cleared = await setNumber(one, null);
    expect(((await cleared.json()) as NovelDto).series?.number).toBeNull();
    // Setting the same number again changes nothing (no new version).
    const before = (await (await getNovel(two.id)).json()) as NovelDto;
    const same = await setNumber(two, 1.5);
    expect(((await same.json()) as NovelDto).version).toBe(before.version);
  });

  it("refuses bad numbers, numbers outside a series and a number another book has", async () => {
    const { books } = await seriesOf(["Shoal", "Reef"]);
    const [shoal, reef] = books as [NovelDto, NovelDto];
    for (const bad of [-1, 10_000, 1.234, "2"]) {
      expect((await setNumber(shoal, bad as number)).status).toBe(400);
    }
    expect((await setNumber(shoal, 2)).status).toBe(200);
    const taken = await setNumber(reef, 2);
    expect(taken.status).toBe(409);
    const body = (await taken.json()) as Envelope;
    expect(body.error.details).toMatchObject({ reason: "series_number_taken", novelId: shoal.id });
    expect(body.error.message).toContain("“Shoal” is already book 2 of this series.");
    // A book in the trash keeps its number, and says so.
    const current = (await (await getNovel(shoal.id)).json()) as NovelDto;
    expect(
      (await lifecycle(shoal.id, { expectedVersion: current.version, action: "trash" })).status,
    ).toBe(200);
    const stillTaken = await setNumber(reef, 2);
    expect(((await stillTaken.json()) as Envelope).error.message).toContain(
      "“Shoal” (in the trash)",
    );
    // A standalone novel has no book number.
    const alone = await createNovel({ title: "Lighthouse" });
    const refused = await setNumber(alone, 1);
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as Envelope).error.details).toMatchObject({
      reason: "not_in_series",
    });
    expect((await setNumber(alone, null)).status).toBe(200);
  });

  it("two books saved with the same number at once: exactly one wins", async () => {
    const { books } = await seriesOf(["Ebb", "Flow"]);
    const results = await Promise.all(books.map((book) => setNumber(book, 7)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409);
    expect(((await loser?.json()) as Envelope).error.details).toMatchObject({
      reason: "series_number_taken",
    });
  });

  it("leaving or changing series, or coming back alone, clears the number", async () => {
    const { series, books } = await seriesOf(["Harbour", "Breakwater", "Jetty"]);
    const [harbour, breakwater, jetty] = books as [NovelDto, NovelDto, NovelDto];
    for (const [book, n] of [
      [harbour, 1],
      [breakwater, 2],
      [jetty, 3],
    ] as const) {
      expect((await setNumber(book, n)).status).toBe(200);
    }
    let current = (await (await getNovel(harbour.id)).json()) as NovelDto;
    const left = await patchNovel(harbour.id, { expectedVersion: current.version, seriesId: null });
    expect(((await left.json()) as NovelDto).series).toBeNull();
    current = (await (await getNovel(harbour.id)).json()) as NovelDto;
    const back = await patchNovel(harbour.id, {
      expectedVersion: current.version,
      seriesId: series.id,
    });
    expect(((await back.json()) as NovelDto).series).toMatchObject({ number: null, position: 3 });

    const other = await createSeries("Deep Water");
    current = (await (await getNovel(breakwater.id)).json()) as NovelDto;
    const moved = await patchNovel(breakwater.id, {
      expectedVersion: current.version,
      seriesId: other.id,
      seriesNumber: 2,
    });
    expect(moved.status).toBe(200);
    expect(((await moved.json()) as NovelDto).series).toMatchObject({ id: other.id, number: 2 });

    // Archive the series, then bring one book back on its own: it loses its number.
    const seriesVersion = (await getSeries(series.id)).version;
    await call(
      seriesLifecycle,
      makeRequest(`/api/v1/series/${series.id}/lifecycle`, {
        body: { expectedVersion: seriesVersion, action: "archive" },
        cookie,
      }),
      { seriesId: series.id },
    );
    current = (await (await getNovel(jetty.id)).json()) as NovelDto;
    const alone = await lifecycle(jetty.id, {
      expectedVersion: current.version,
      action: "unarchive",
      detachFromSeries: true,
    });
    expect(alone.status).toBe(200);
    const row = await db.novel.findUniqueOrThrow({ where: { id: jetty.id } });
    expect([row.seriesId, row.seriesNumber]).toEqual([null, null]);
  });

  it("a duplicate the database catches names the column, so the service can explain it", async () => {
    const { books } = await seriesOf(["Swell", "Surge"]);
    const [swell, surge] = books as [NovelDto, NovelDto];
    await db.novel.update({ where: { id: swell.id }, data: { seriesNumber: 4 } });
    const error = await db.novel
      .update({ where: { id: surge.id }, data: { seriesNumber: 4 } })
      .then(
        () => null,
        (e: unknown) => e as { code?: string; meta?: unknown },
      );
    expect(error?.code).toBe("P2002");
    expect(JSON.stringify(error?.meta ?? {})).toContain("seriesNumber");
  });

  it("the database refuses a number outside a series or out of range", async () => {
    const alone = await createNovel({ title: "Driftwood" });
    await expect(
      db.$executeRaw`UPDATE "Novel" SET "seriesNumber" = 1 WHERE id = ${alone.id}::uuid`,
    ).rejects.toThrow();
    const { books } = await seriesOf(["Spray"]);
    const spray = books[0] as NovelDto;
    await expect(
      db.$executeRaw`UPDATE "Novel" SET "seriesNumber" = -0.5 WHERE id = ${spray.id}::uuid`,
    ).rejects.toThrow();
  });
});

describe("archive, trash and permanent deletion (LIB-007, FND-020)", () => {
  it("archived novels leave the active shelf and come back on restore", async () => {
    const novel = await createNovel({ title: "Quiet Harbour" });
    const archived = (await (
      await lifecycle(novel.id, { expectedVersion: 1, action: "archive" })
    ).json()) as NovelDto;
    expect(archived.archivedAt).not.toBeNull();
    expect((await listNovels()).items).toHaveLength(0);
    expect((await listNovels("?show=archived")).items.map((n) => n.id)).toEqual([novel.id]);
    const restored = await lifecycle(novel.id, { expectedVersion: 2, action: "unarchive" });
    expect(((await restored.json()) as NovelDto).archivedAt).toBeNull();
    expect((await listNovels()).items).toHaveLength(1);
  });

  it("archiving a series archives its books with it; a book needs an explicit destination to come back alone", async () => {
    const series = await createSeries("Northwind");
    const book = await createNovel({ title: "Gale", seriesId: series.id });
    const seriesVersion = (await getSeries(series.id)).version;
    const archive = await call(
      seriesLifecycle,
      makeRequest(`/api/v1/series/${series.id}/lifecycle`, {
        body: { expectedVersion: seriesVersion, action: "archive" },
        cookie,
      }),
      { seriesId: series.id },
    );
    expect(archive.status).toBe(200);
    expect((await listNovels()).items).toHaveLength(0);
    expect((await listNovels("?show=archived")).items.map((n) => n.title)).toEqual(["Gale"]);

    const refused = await lifecycle(book.id, { expectedVersion: 1, action: "unarchive" });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as Envelope).error.details).toMatchObject({
      reason: "series_inactive",
    });

    const detached = await lifecycle(book.id, {
      expectedVersion: 1,
      action: "unarchive",
      detachFromSeries: true,
    });
    expect(detached.status).toBe(200);
    expect(await detached.json()).toMatchObject({ series: null, archivedAt: null });
    expect((await listNovels()).items.map((n) => n.title)).toEqual(["Gale"]);
  });

  it("a series with books cannot go to the trash", async () => {
    const series = await createSeries("Hearthstone");
    await createNovel({ title: "Ember", seriesId: series.id });
    const response = await call(
      seriesLifecycle,
      makeRequest(`/api/v1/series/${series.id}/lifecycle`, {
        body: { expectedVersion: (await getSeries(series.id)).version, action: "trash" },
        cookie,
      }),
      { seriesId: series.id },
    );
    expect(response.status).toBe(409);
    expect(((await response.json()) as Envelope).error.details).toMatchObject({
      reason: "series_not_empty",
      books: 1,
    });
  });

  it("permanent deletion needs the trash, the exact title and the current version", async () => {
    const novel = await createNovel({ title: "Paper Moth" });
    const purge = (body: Record<string, unknown>) =>
      call(
        novelRoute.DELETE,
        makeRequest(`/api/v1/novels/${novel.id}`, { method: "DELETE", body, cookie }),
        { novelId: novel.id },
      );

    expect((await purge({ expectedVersion: 1, confirmTitle: "Paper Moth" })).status).toBe(409);
    await lifecycle(novel.id, { expectedVersion: 1, action: "trash" });
    expect((await listNovels("?show=trash")).items).toHaveLength(1);
    expect((await purge({ expectedVersion: 2, confirmTitle: "paper moth" })).status).toBe(400);
    expect((await purge({ expectedVersion: 1, confirmTitle: "Paper Moth" })).status).toBe(409);
    expect((await purge({ expectedVersion: 2, confirmTitle: "Paper Moth" })).status).toBe(204);
    expect(await db.novel.count()).toBe(0);
    const audit = await db.auditEvent.findFirst({ where: { action: "novel.purge" } });
    expect(audit?.objectId).toBe(novel.id);
  });

  it("a trashed book still blocks permanent deletion of its series", async () => {
    const series = await createSeries("Lowtide");
    const book = await createNovel({ title: "Ebb", seriesId: series.id });
    await lifecycle(book.id, { expectedVersion: 1, action: "trash" });
    let version = (await getSeries(series.id)).version;
    const trash = await call(
      seriesLifecycle,
      makeRequest(`/api/v1/series/${series.id}/lifecycle`, {
        body: { expectedVersion: version, action: "trash" },
        cookie,
      }),
      { seriesId: series.id },
    );
    expect(trash.status).toBe(200);
    version = ((await trash.json()) as SeriesDto).version;
    const purge = await call(
      seriesItem.DELETE,
      makeRequest(`/api/v1/series/${series.id}`, {
        method: "DELETE",
        body: { expectedVersion: version, confirmTitle: "Lowtide" },
        cookie,
      }),
      { seriesId: series.id },
    );
    expect(purge.status).toBe(409);
    expect(((await purge.json()) as Envelope).error.details).toMatchObject({
      reason: "series_has_books",
    });
  });

  it("a trashed novel cannot be edited until restored", async () => {
    const novel = await createNovel({ title: "Dustjacket" });
    await lifecycle(novel.id, { expectedVersion: 1, action: "trash" });
    const response = await patchNovel(novel.id, { expectedVersion: 2, title: "Changed" });
    expect(response.status).toBe(409);
  });
});

describe("listing: search, filter, sort and pagination (LIB-004)", () => {
  it("searches title, author and description; filters by status", async () => {
    await createNovel({ title: "Copper Bells", authorName: "Wren Hollis", status: "drafting" });
    await createNovel({ title: "Low Fog", description: "A lighthouse keeper's ledger." });
    await createNovel({ title: "Bellwether", status: "idea" });
    expect((await listNovels("?q=bell")).items.map((n) => n.title).sort()).toEqual([
      "Bellwether",
      "Copper Bells",
    ]);
    expect((await listNovels("?q=hollis")).items.map((n) => n.title)).toEqual(["Copper Bells"]);
    expect((await listNovels("?q=LIGHTHOUSE")).items.map((n) => n.title)).toEqual(["Low Fog"]);
    expect((await listNovels("?status=idea")).items.map((n) => n.title)).toEqual(["Bellwether"]);
  });

  it("pages through results with a stable cursor in every sort", async () => {
    const titles = ["Echo", "Alder", "Delta", "Birch", "Cedar"];
    for (const title of titles) await createNovel({ title });
    for (const sort of ["manual", "title", "updated", "created"]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const query: string = `?sort=${sort}&limit=2${cursor ? `&cursor=${cursor}` : ""}`;
        const page = await listNovels(query);
        seen.push(...page.items.map((n) => n.title));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen.sort(), sort).toEqual([...titles].sort());
    }
    expect((await listNovels("?sort=title")).items.map((n) => n.title)).toEqual([
      "Alder",
      "Birch",
      "Cedar",
      "Delta",
      "Echo",
    ]);
  });

  it("rejects out-of-range limits and unknown sorts", async () => {
    expect(
      (await call(novels.GET, makeRequest("/api/v1/novels?limit=1000", { cookie }))).status,
    ).toBe(400);
    expect(
      (await call(novels.GET, makeRequest("/api/v1/novels?sort=random", { cookie }))).status,
    ).toBe(400);
  });

  it("moves a novel in manual order", async () => {
    const a = await createNovel({ title: "A" });
    const b = await createNovel({ title: "B" });
    const c = await createNovel({ title: "C" });
    // Newest first: C, B, A. Move C after A.
    const response = await call(
      novelMove,
      makeRequest(`/api/v1/novels/${c.id}/move`, {
        body: { expectedVersion: 1, afterId: a.id },
        cookie,
      }),
      { novelId: c.id },
    );
    expect(response.status).toBe(200);
    expect((await listNovels()).items.map((n) => n.id)).toEqual([b.id, a.id, c.id]);
    // And back to the top.
    await call(
      novelMove,
      makeRequest(`/api/v1/novels/${c.id}/move`, {
        body: { expectedVersion: 2, afterId: null },
        cookie,
      }),
      { novelId: c.id },
    );
    expect((await listNovels()).items.map((n) => n.id)).toEqual([c.id, b.id, a.id]);
  });
});

describe("workspace isolation (FND-009, gate: no cross-project leaks or invalid links)", () => {
  it("another workspace's user sees nothing and can change nothing", async () => {
    const series = await createSeries("Private Series");
    const novel = await createNovel({ title: "Private Novel", seriesId: series.id });
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);

    expect((await listNovels("", other)).items).toEqual([]);
    expect((await listNovels("?show=archived", other)).items).toEqual([]);
    expect((await getNovel(novel.id, other)).status).toBe(404);
    expect(
      (await patchNovel(novel.id, { expectedVersion: 1, title: "Stolen" }, other)).status,
    ).toBe(404);
    const seriesGet = await call(
      seriesItem.GET,
      makeRequest(`/api/v1/series/${series.id}`, { cookie: other }),
      {
        seriesId: series.id,
      },
    );
    expect(seriesGet.status).toBe(404);
    const lifecycleOther = await call(
      novelLifecycle,
      makeRequest(`/api/v1/novels/${novel.id}/lifecycle`, {
        body: { expectedVersion: 1, action: "trash" },
        cookie: other,
      }),
      { novelId: novel.id },
    );
    expect(lifecycleOther.status).toBe(404);
    expect((await db.novel.findUniqueOrThrow({ where: { id: novel.id } })).title).toBe(
      "Private Novel",
    );
  });

  it("a novel cannot be linked to another workspace's series (API and database)", async () => {
    const theirs = await createSeries("Owner's Series");
    const otherIds = await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    const mine = await createNovel({ title: "Other's Novel" }, other);

    expect(
      (await patchNovel(mine.id, { expectedVersion: 1, seriesId: theirs.id }, other)).status,
    ).toBe(404);
    const viaCreate = await call(
      novels.POST,
      makeRequest("/api/v1/novels", {
        body: { title: "Sneaky", seriesId: theirs.id },
        cookie: other,
      }),
    );
    expect(viaCreate.status).toBe(404);

    // Even a direct database write cannot create the link: the composite foreign key
    // (seriesId, workspaceId) → Series(id, workspaceId) refuses it.
    await expect(
      db.$executeRaw`UPDATE "Novel" SET "seriesId" = ${theirs.id}::uuid, "seriesRank" = 'a0' WHERE "id" = ${mine.id}::uuid`,
    ).rejects.toThrow();
    expect((await db.novel.findUniqueOrThrow({ where: { id: mine.id } })).workspaceId).toBe(
      otherIds.workspaceId,
    );
  });

  it("moving after another workspace's novel is a 404", async () => {
    const mine = await createNovel({ title: "Mine" });
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    const theirs = await createNovel({ title: "Theirs" }, other);
    const response = await call(
      novelMove,
      makeRequest(`/api/v1/novels/${mine.id}/move`, {
        body: { expectedVersion: 1, afterId: theirs.id },
        cookie,
      }),
      { novelId: mine.id },
    );
    expect(response.status).toBe(404);
  });
});
