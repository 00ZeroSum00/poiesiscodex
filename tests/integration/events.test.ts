import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as actChapters from "@/app/api/v1/acts/[actId]/chapters/route.ts";
import * as calendarItem from "@/app/api/v1/calendars/[calendarId]/route.ts";
import * as chapterScenes from "@/app/api/v1/chapters/[chapterId]/scenes/route.ts";
import * as entryLifecycle from "@/app/api/v1/codex/entries/[entryId]/lifecycle/route.ts";
import * as eventLifecycle from "@/app/api/v1/events/[eventId]/lifecycle/route.ts";
import * as eventItem from "@/app/api/v1/events/[eventId]/route.ts";
import * as novelActs from "@/app/api/v1/novels/[novelId]/acts/route.ts";
import * as novelCalendars from "@/app/api/v1/novels/[novelId]/calendars/route.ts";
import * as novelCodex from "@/app/api/v1/novels/[novelId]/codex/route.ts";
import * as novelEvents from "@/app/api/v1/novels/[novelId]/events/route.ts";
import * as novelLifecycle from "@/app/api/v1/novels/[novelId]/lifecycle/route.ts";
import * as novelItem from "@/app/api/v1/novels/[novelId]/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as purge from "@/app/api/v1/purge/route.ts";
import * as purgePreview from "@/app/api/v1/purge/preview/route.ts";
import * as sceneLifecycle from "@/app/api/v1/scenes/[sceneId]/lifecycle/route.ts";
import * as sceneMove from "@/app/api/v1/scenes/[sceneId]/move/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import { db } from "@/server/db/client.ts";
import type { CalendarDto, EventDto } from "@/shared/schemas/chronology.ts";
import type { EntryDto } from "@/shared/schemas/codex.ts";
import type { NovelDto, SeriesDto } from "@/shared/schemas/library.ts";
import type { PurgePreviewDto } from "@/shared/schemas/purge.ts";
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

// Story events (P14-02, ADR-128, EXN-003): dates in Gregorian and custom calendars, order by
// date alone (the manuscript can be reordered without touching it), links to entries and
// scenes within scope, filters, calendar edits that re-check and re-sort events, lifecycle,
// permanent deletion, and isolation between workspaces.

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
const send = (
  handler: Handler,
  params: Record<string, string>,
  body?: unknown,
  method?: string,
  as = cookie,
  path = "/x",
) =>
  call(
    handler,
    makeRequest(path, {
      ...(body === undefined ? {} : { body }),
      ...(method ? { method } : {}),
      cookie: as,
    }),
    params,
  );

async function ok<T>(response: Promise<Response>, status = 200): Promise<T> {
  const res = await response;
  if (res.status !== status)
    throw new Error(`Expected ${String(status)}, got ${String(res.status)}: ${await res.text()}`);
  return (res.status === 204 ? undefined : await res.json()) as T;
}

async function refused(response: Promise<Response>, status: number, reason?: string) {
  const res = await response;
  const text = await res.text();
  expect(res.status, text).toBe(status);
  if (reason) expect(text).toContain(reason);
  return JSON.parse(text) as { error: { message: string; details?: unknown } };
}

const VALE = {
  name: "Reckoning of the Vale",
  months: [
    { name: "Thawmoon", days: 30 },
    { name: "Highsun", days: 40 },
    { name: "Frostfall", days: 30 },
  ],
  eras: [
    { name: "Before the Founding", label: "BF", startYear: null, backward: true },
    { name: "First Age", label: "FA", startYear: 1, backward: false },
  ],
};

const d = (year: number, month: number | null = null, day: number | null = null) => ({
  year,
  month,
  day,
});

const novel = (title: string, seriesId?: string) =>
  ok<NovelDto>(send(novels.POST, {}, { title, ...(seriesId ? { seriesId } : {}) }), 201);
const calendar = (novelId: string, body: unknown = VALE) =>
  ok<CalendarDto>(send(novelCalendars.POST, { novelId }, body, "POST"), 201);
const create = (novelId: string, body: Record<string, unknown>) =>
  send(novelEvents.POST, { novelId }, body, "POST");
const event = (novelId: string, body: Record<string, unknown>) =>
  ok<EventDto>(create(novelId, body), 201);
const list = (novelId: string, query = "", as = cookie) =>
  ok<EventDto[]>(
    send(
      novelEvents.GET,
      { novelId },
      undefined,
      "GET",
      as,
      `/api/v1/novels/${novelId}/events${query}`,
    ),
  );
const patch = (eventId: string, body: Record<string, unknown>, as = cookie) =>
  send(eventItem.PATCH, { eventId }, body, "PATCH", as);
const lifecycle = (eventId: string, action: string, expectedVersion: number) =>
  ok<EventDto>(send(eventLifecycle.POST, { eventId }, { action, expectedVersion }, "POST"));

/** A novel with two chapters and three scenes, and two characters. */
async function book(title = "Tidewater Oath", seriesId?: string) {
  const n = await novel(title, seriesId);
  const act = await ok<ActDto>(send(novelActs.POST, { novelId: n.id }, { title: "One" }), 201);
  const ch1 = await ok<ChapterDto>(send(actChapters.POST, { actId: act.id }, { title: "A" }), 201);
  const ch2 = await ok<ChapterDto>(send(actChapters.POST, { actId: act.id }, { title: "B" }), 201);
  const scenes: SceneDto[] = [];
  for (const [chapter, sceneTitle] of [
    [ch1, "Harbour"],
    [ch1, "Storm"],
    [ch2, "Wreck"],
  ] as const)
    scenes.push(
      await ok<SceneDto>(
        send(chapterScenes.POST, { chapterId: chapter.id }, { title: sceneTitle }),
        201,
      ),
    );
  const mira = await ok<EntryDto>(
    send(novelCodex.POST, { novelId: n.id }, { type: "character", name: "Mira" }),
    201,
  );
  const oren = await ok<EntryDto>(
    send(novelCodex.POST, { novelId: n.id }, { type: "character", name: "Oren" }),
    201,
  );
  return { novel: n, chapters: [ch1, ch2], scenes, mira, oren };
}

describe("story events", () => {
  it("orders events by story date alone, so reordering the manuscript changes nothing", async () => {
    const { novel: n, chapters, scenes } = await book();
    // Created out of order, each linked to a scene in manuscript order.
    const wreck = await event(n.id, {
      title: "The wreck",
      start: d(1888, 11, 2),
      sceneIds: [scenes[2]?.id],
    });
    const birth = await event(n.id, {
      title: "Mira is born",
      kind: "birth",
      start: d(1861, 3, 12),
      certainty: "approximate",
    });
    const storm = await event(n.id, {
      title: "The great storm",
      start: d(1888, 10),
      end: d(1888, 11, 3),
      sceneIds: [scenes[1]?.id],
    });
    const war = await event(n.id, { title: "The war", start: d(-43, 3, 15), end: d(-40) });
    expect(birth).toMatchObject({ when: "c. 12 March 1861", calendarName: "Gregorian" });
    expect(storm.when).toBe("October 1888 – 3 November 1888");
    expect(war.when).toBe("15 March 44 BCE – 41 BCE");

    const order = async () => (await list(n.id)).map((e) => e.title);
    const before = await order();
    expect(before).toEqual(["The war", "Mira is born", "The great storm", "The wreck"]);
    const dates = await db.storyEvent.findMany({ orderBy: { id: "asc" } });

    // Move the Wreck scene to the first chapter, before the Harbour scene.
    const fresh = await db.scene.findUniqueOrThrow({ where: { id: scenes[2]?.id ?? "" } });
    await ok(
      send(
        sceneMove.POST,
        { sceneId: fresh.id },
        { expectedVersion: fresh.version, parentId: chapters[0]?.id, afterId: null },
        "POST",
      ),
    );
    expect(await order()).toEqual(before);
    expect(await db.storyEvent.findMany({ orderBy: { id: "asc" } })).toEqual(dates);
    expect(wreck.scenes.map((s) => s.title)).toEqual(["Wreck"]);
  });

  it("refuses dates the calendar doesn't have, and ranges that end first, storing nothing", async () => {
    const { novel: n } = await book();
    await refused(create(n.id, { title: "Leap", start: d(1900, 2, 29) }), 400, "28 days that year");
    await refused(
      create(n.id, { title: "Backwards", start: d(1888), end: d(1887) }),
      400,
      "end is before",
    );
    await refused(
      create(n.id, { title: "No month", start: d(1888, null, 3) }),
      400,
      "Choose a month",
    );
    await refused(create(n.id, { title: "Month 13", start: d(1888, 13) }), 400);
    await refused(create(n.id, { title: " ", start: d(1888) }), 400);
    expect(await db.storyEvent.count()).toBe(0);
    // An end inside the start's own period is fine: March 1888 to "1888".
    await event(n.id, { title: "Spring", start: d(1888, 3), end: d(1888) });
  });

  it("uses the novel's and its series' calendars, never another book's", async () => {
    const series = await ok<SeriesDto>(send(seriesList.POST, {}, { title: "Harbor Lights" }), 201);
    const one = await novel("Book One", series.id);
    const two = await novel("Book Two", series.id);
    const shared = await calendar(one.id, { ...VALE, scope: "series" });
    const own = await calendar(one.id, { ...VALE, name: "Book One reckoning" });

    const founding = await event(two.id, {
      title: "The founding",
      calendarId: shared.id,
      start: d(1, 2, 40),
    });
    expect(founding).toMatchObject({ when: "40 Highsun 1 FA", calendarName: VALE.name });
    await refused(
      create(two.id, { title: "Elsewhere", calendarId: own.id, start: d(1) }),
      409,
      "out_of_scope",
    );
    await refused(
      create(one.id, { title: "Series-wide", scope: "series", calendarId: own.id, start: d(1) }),
      409,
      "out_of_scope",
    );
    await refused(
      create(one.id, { title: "Bad day", calendarId: shared.id, start: d(1, 1, 31) }),
      400,
      "Thawmoon has 30 days",
    );

    // An archived calendar keeps its events but takes no new ones.
    await ok(
      send(
        calendarItem.PATCH,
        { calendarId: own.id },
        { expectedVersion: 1, archived: true },
        "PATCH",
      ),
    );
    await refused(
      create(one.id, { title: "Late", calendarId: own.id, start: d(1) }),
      409,
      "calendar_archived",
    );

    // Gregorian first, then each calendar; a series event is seen from every book.
    await event(one.id, { title: "Real world", start: d(2020) });
    await event(one.id, {
      title: "Shared lore",
      scope: "series",
      calendarId: shared.id,
      start: d(-5),
    });
    expect((await list(one.id)).map((e) => [e.title, e.when])).toEqual([
      ["Real world", "2020"],
      ["Shared lore", "6 BF"],
    ]);
    expect((await list(two.id)).map((e) => e.title)).toEqual(["Shared lore", "The founding"]);
  });

  it("links entries and scenes within scope, filters by them, and replaces links on edit", async () => {
    const { novel: n, scenes, mira, oren } = await book();
    const other = await book("Saltmarsh Crown");
    const met = await event(n.id, {
      title: "Mira meets Oren",
      start: d(1880, 6, 1),
      entryIds: [mira.id, oren.id],
      sceneIds: [scenes[0]?.id],
    });
    expect(met.entries.map((e) => e.name)).toEqual(["Mira", "Oren"]);
    expect(met.scenes).toEqual([
      { id: scenes[0]?.id, title: "Harbour", novelId: n.id, available: true },
    ]);
    await event(n.id, { title: "Oren leaves", kind: "event", start: d(1885), entryIds: [oren.id] });
    await event(n.id, {
      title: "Oren dies",
      kind: "death",
      start: d(1890),
      certainty: "uncertain",
      entryIds: [oren.id],
    });

    await refused(
      create(n.id, { title: "Stray", start: d(1880), sceneIds: [other.scenes[0]?.id] }),
      409,
      "out_of_scope",
    );
    await refused(
      create(n.id, { title: "Stray", start: d(1880), entryIds: [other.mira.id] }),
      409,
      "out_of_scope",
    );
    await refused(
      create(n.id, { title: "Twice", start: d(1880), entryIds: [mira.id, mira.id] }),
      400,
    );

    const titles = async (query: string) => (await list(n.id, query)).map((e) => e.title);
    expect(await titles(`?entryId=${mira.id}`)).toEqual(["Mira meets Oren"]);
    expect(await titles(`?entryId=${oren.id}`)).toEqual([
      "Mira meets Oren",
      "Oren leaves",
      "Oren dies",
    ]);
    expect(await titles(`?sceneId=${scenes[0]?.id ?? ""}`)).toEqual(["Mira meets Oren"]);
    expect(await titles("?kind=death")).toEqual(["Oren dies"]);
    expect(await titles("?certainty=uncertain")).toEqual(["Oren dies"]);
    expect(await titles("?calendar=gregorian")).toHaveLength(3);
    await refused(
      send(
        novelEvents.GET,
        { novelId: n.id },
        undefined,
        "GET",
        cookie,
        `/api/v1/novels/${n.id}/events?kind=battle`,
      ),
      400,
    );

    // Replace links: Oren off, a second scene on. A trashed entry stays linked, marked.
    const edited = await ok<EventDto>(
      patch(met.id, {
        expectedVersion: 1,
        entryIds: [mira.id],
        sceneIds: [scenes[0]?.id, scenes[1]?.id],
      }),
    );
    expect(edited.entries.map((e) => e.name)).toEqual(["Mira"]);
    expect(edited.scenes.map((s) => s.title)).toEqual(["Harbour", "Storm"]);
    const miraRow = await db.codexEntry.findUniqueOrThrow({ where: { id: mira.id } });
    await ok(
      send(
        entryLifecycle.POST,
        { entryId: mira.id },
        { action: "trash", expectedVersion: miraRow.version },
        "POST",
      ),
    );
    const kept = await ok<EventDto>(
      patch(met.id, { expectedVersion: 2, title: "Mira and Oren meet" }),
    );
    expect(kept.entries).toEqual([expect.objectContaining({ name: "Mira", available: false })]);
    // ...but a trashed entry can't be newly linked: unlink it, then try to link it again.
    await ok(patch(met.id, { expectedVersion: 3, entryIds: [oren.id] }));
    await refused(patch(met.id, { expectedVersion: 4, entryIds: [oren.id, mira.id] }), 404);
  });

  it("re-checks and re-sorts events when their calendar changes, and won't delete one in use", async () => {
    const { novel: n } = await book();
    const vale = await calendar(n.id);
    const late = await event(n.id, {
      title: "Late in Highsun",
      calendarId: vale.id,
      start: d(3, 2, 35),
    });
    const frost = await event(n.id, {
      title: "Early Frostfall",
      calendarId: vale.id,
      start: d(3, 3, 1),
    });
    expect((await list(n.id)).map((e) => e.title)).toEqual(["Late in Highsun", "Early Frostfall"]);

    // Shortening Highsun to 30 days would leave day 35 behind: refused, nothing changes.
    const shorter = VALE.months.map((m) => (m.name === "Highsun" ? { ...m, days: 30 } : m));
    const body = await refused(
      send(
        calendarItem.PATCH,
        { calendarId: vale.id },
        { expectedVersion: 1, months: shorter },
        "PATCH",
      ),
      409,
      "dates_invalid",
    );
    expect(body.error.message).toContain("“Late in Highsun”");
    expect((await db.storyCalendar.findUniqueOrThrow({ where: { id: vale.id } })).version).toBe(1);

    // Removing Highsun would take the event's month away: refused too.
    const stored = await ok<CalendarDto>(
      send(calendarItem.GET, { calendarId: vale.id }, undefined, "GET"),
    );
    const [thaw, high, frostMonth] = stored.months;
    const removed = await refused(
      send(
        calendarItem.PATCH,
        { calendarId: vale.id },
        { expectedVersion: 1, months: [thaw, frostMonth] },
        "PATCH",
      ),
      409,
      "dates_invalid",
    );
    expect(JSON.stringify(removed)).toContain("Its month would be removed.");

    // Moving Frostfall before Highsun: each event stays in its own month, and they re-sort.
    await ok(
      send(
        calendarItem.PATCH,
        { calendarId: vale.id },
        { expectedVersion: 1, months: [thaw, frostMonth, { ...high, name: "High Summer" }] },
        "PATCH",
      ),
    );
    const after = await list(n.id);
    expect(after.map((e) => [e.title, e.when])).toEqual([
      ["Early Frostfall", "1 Frostfall 3 FA"],
      ["Late in Highsun", "35 High Summer 3 FA"],
    ]);
    // The month numbers changed underneath, so both events have a new version.
    expect(after.find((e) => e.id === late.id)).toMatchObject({ start: d(3, 3, 35), version: 2 });
    expect(after.find((e) => e.id === frost.id)).toMatchObject({ start: d(3, 2, 1), version: 2 });

    // In use (even from the trash): the calendar can't be deleted.
    await lifecycle(late.id, "trash", 2);
    await refused(
      send(calendarItem.DELETE, { calendarId: vale.id }, { expectedVersion: 2 }, "DELETE"),
      409,
      "calendar_in_use",
    );
  });

  it("keeps sort positions right when a calendar and its events change at the same time", async () => {
    const { novel: n } = await book();
    const vale = await calendar(n.id);
    const events = [];
    for (const [i, title] of ["Ash", "Brine", "Cinder", "Dune"].entries())
      events.push(await event(n.id, { title, calendarId: vale.id, start: d(2, 2, i + 1) }));
    const stored = await ok<CalendarDto>(
      send(calendarItem.GET, { calendarId: vale.id }, undefined, "GET"),
    );
    let version = stored.version;
    for (let round = 0; round < 4; round++) {
      // Lengthen Thawmoon while every event moves to another day of Highsun.
      const months = stored.months.map((m) =>
        m.name === "Thawmoon" ? { ...m, days: 30 + round + 1 } : m,
      );
      const results = await Promise.all([
        send(
          calendarItem.PATCH,
          { calendarId: vale.id },
          { expectedVersion: version, months },
          "PATCH",
        ),
        ...events.map(async (e) => {
          const current = await db.storyEvent.findUniqueOrThrow({ where: { id: e.id } });
          return patch(e.id, { expectedVersion: current.version, start: d(2, 2, round + 10) });
        }),
      ]);
      for (const res of results) expect(res.status, await res.clone().text()).toBe(200);
      version += 1;
      // Every stored position matches the date under the calendar as it is now.
      const thawDays = 30 + round + 1;
      for (const row of await db.storyEvent.findMany({ where: { calendarId: vale.id } })) {
        const first = 2 * (thawDays + 70) + thawDays + (round + 10) - 1;
        expect(Number(row.sortFirst), row.title).toBe(first);
      }
    }
  });

  it("archives, trashes, restores and deletes permanently, with versions checked", async () => {
    const { novel: n, scenes, mira } = await book();
    const made = await event(n.id, {
      title: "Lantern night",
      start: d(1888, 12, 24),
      entryIds: [mira.id],
      sceneIds: [scenes[0]?.id],
    });
    await refused(patch(made.id, { expectedVersion: 7, title: "Stale" }), 409, "version_conflict");
    const archived = await lifecycle(made.id, "archive", 1);
    expect(await list(n.id)).toEqual([]);
    expect((await list(n.id, "?show=archived")).map((e) => e.id)).toEqual([made.id]);
    const unarchived = await lifecycle(made.id, "unarchive", archived.version);
    const trashed = await lifecycle(made.id, "trash", unarchived.version);
    expect((await list(n.id, "?show=trash")).map((e) => e.id)).toEqual([made.id]);
    await refused(
      patch(made.id, { expectedVersion: trashed.version, title: "No" }),
      409,
      "in_trash",
    );

    const preview = await ok<PurgePreviewDto>(
      send(
        purgePreview.GET,
        {},
        undefined,
        "GET",
        cookie,
        `/api/v1/purge/preview?kind=story_event&id=${made.id}`,
      ),
    );
    expect(preview.clears).toEqual([
      { key: "entry_links", label: "Linked Codex entries", count: 1 },
      { key: "scene_links", label: "Linked scenes", count: 1 },
    ]);
    await ok(
      send(
        purge.POST,
        {},
        { kind: "story_event", id: made.id, expectedVersion: trashed.version, confirm: true },
        "POST",
      ),
    );
    expect(await db.storyEvent.count()).toBe(0);
    expect(await db.storyEventLink.count()).toBe(0);
    expect(await db.codexEntry.count({ where: { id: mira.id } })).toBe(1);

    // An event that is not in the trash can't be deleted permanently.
    const live = await event(n.id, { title: "Still here", start: d(1890) });
    await refused(
      send(
        purge.POST,
        {},
        { kind: "story_event", id: live.id, expectedVersion: 1, confirm: true },
        "POST",
      ),
      409,
      "not_in_trash",
    );
    const actions = (await db.auditEvent.findMany({ where: { objectType: "story_event" } })).map(
      (a) => a.action,
    );
    expect(actions).toContain("chronology.event_lifecycle");
    expect(JSON.stringify(await db.auditEvent.findMany())).not.toContain("Lantern night");
  });

  it("lists event links in scene and entry deletion previews, and drops them with the scene", async () => {
    const { novel: n, scenes, mira } = await book();
    const made = await event(n.id, {
      title: "Shipwreck",
      start: d(1888),
      sceneIds: [scenes[2]?.id],
      entryIds: [mira.id],
    });
    const scene = await db.scene.findUniqueOrThrow({ where: { id: scenes[2]?.id ?? "" } });
    await ok(
      send(
        sceneLifecycle.POST,
        { sceneId: scene.id },
        { action: "archive", expectedVersion: scene.version },
        "POST",
      ),
    );
    // Archiving answers with the outline; the scene's own version is read back.
    const archived = await db.scene.findUniqueOrThrow({ where: { id: scene.id } });
    const preview = await ok<PurgePreviewDto>(
      send(
        purgePreview.GET,
        {},
        undefined,
        "GET",
        cookie,
        `/api/v1/purge/preview?kind=scene&id=${scene.id}`,
      ),
    );
    expect(preview.clears).toContainEqual({
      key: "events",
      label: "Links from story events",
      count: 1,
    });
    await ok(
      send(
        purge.POST,
        {},
        { kind: "scene", id: scene.id, expectedVersion: archived.version, confirm: true },
        "POST",
      ),
    );
    const after = await ok<EventDto>(send(eventItem.GET, { eventId: made.id }, undefined, "GET"));
    expect(after.scenes).toEqual([]);
    expect(after.entries.map((e) => e.name)).toEqual(["Mira"]);

    const row = await db.codexEntry.findUniqueOrThrow({ where: { id: mira.id } });
    await ok(
      send(
        entryLifecycle.POST,
        { entryId: mira.id },
        { action: "trash", expectedVersion: row.version },
        "POST",
      ),
    );
    const entryPreview = await ok<PurgePreviewDto>(
      send(
        purgePreview.GET,
        {},
        undefined,
        "GET",
        cookie,
        `/api/v1/purge/preview?kind=entry&id=${mira.id}`,
      ),
    );
    expect(entryPreview.clears).toContainEqual({
      key: "events",
      label: "Links from story events",
      count: 1,
    });
  });

  it("goes with its novel when the novel is permanently deleted, calendars included", async () => {
    const { novel: n } = await book("Gone Tomorrow");
    const vale = await calendar(n.id);
    await event(n.id, { title: "Ending", calendarId: vale.id, start: d(9) });
    await ok(
      send(novelLifecycle.POST, { novelId: n.id }, { expectedVersion: 1, action: "trash" }, "POST"),
    );
    const trashed = await db.novel.findUniqueOrThrow({ where: { id: n.id } });
    await ok(
      send(
        novelItem.DELETE,
        { novelId: n.id },
        { expectedVersion: trashed.version, confirmTitle: "Gone Tomorrow" },
        "DELETE",
      ),
      204,
    );
    expect(await db.storyEvent.count()).toBe(0);
    expect(await db.storyCalendar.count()).toBe(0);
  });

  it("is invisible to another workspace, and refuses its changes", async () => {
    const { novel: n } = await book("Private Tides");
    const made = await event(n.id, { title: "Secret", start: d(1900) });
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    await refused(send(novelEvents.GET, { novelId: n.id }, undefined, "GET", other), 404);
    await refused(send(eventItem.GET, { eventId: made.id }, undefined, "GET", other), 404);
    await refused(patch(made.id, { expectedVersion: 1, title: "Taken" }, other), 404);
    await refused(
      send(
        eventLifecycle.POST,
        { eventId: made.id },
        { action: "trash", expectedVersion: 1 },
        "POST",
        other,
      ),
      404,
    );
    expect((await list(n.id))[0]).toMatchObject({ title: "Secret", version: 1 });
  });
});
