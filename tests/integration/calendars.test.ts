import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as calendarItem from "@/app/api/v1/calendars/[calendarId]/route.ts";
import * as novelCalendars from "@/app/api/v1/novels/[novelId]/calendars/route.ts";
import * as novelLifecycle from "@/app/api/v1/novels/[novelId]/lifecycle/route.ts";
import * as novelItem from "@/app/api/v1/novels/[novelId]/route.ts";
import * as novels from "@/app/api/v1/novels/route.ts";
import * as seriesList from "@/app/api/v1/series/route.ts";
import { db } from "@/server/db/client.ts";
import type { CalendarDto } from "@/shared/schemas/chronology.ts";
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

// Calendars for story dates (P14-01, ADR-128, EXN-003): novel and series scope, checks,
// versions, archive, deletion, purge with the novel, and isolation between workspaces.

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
) =>
  call(
    handler,
    makeRequest("/x", {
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

async function refused(response: Promise<Response>, status: number) {
  const res = await response;
  expect(res.status).toBe(status);
  return (await res.json()) as {
    error: { code: string; message: string; details?: { issues?: { message: string }[] } };
  };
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

const novel = (title: string, seriesId?: string) =>
  ok<NovelDto>(send(novels.POST, {}, { title, ...(seriesId ? { seriesId } : {}) }), 201);
const create = (novelId: string, body: unknown) =>
  send(novelCalendars.POST, { novelId }, body, "POST");
const list = (novelId: string, as = cookie) =>
  ok<CalendarDto[]>(send(novelCalendars.GET, { novelId }, undefined, "GET", as));
const patch = (calendarId: string, body: unknown, as = cookie) =>
  send(calendarItem.PATCH, { calendarId }, body, "PATCH", as);

describe("calendars", () => {
  it("creates, reads, renames and edits a novel's calendar, with versions and an audit trail", async () => {
    const book = await novel("Tidewater Oath");
    const made = await ok<CalendarDto>(create(book.id, VALE), 201);
    expect(made).toMatchObject({
      name: VALE.name,
      scope: { kind: "novel", id: book.id, title: "Tidewater Oath" },
      months: VALE.months,
      eras: VALE.eras,
      version: 1,
      archivedAt: null,
    });
    expect(
      await ok<CalendarDto>(send(calendarItem.GET, { calendarId: made.id }, undefined, "GET")),
    ).toEqual(made);

    const months = [...VALE.months, { name: "Longnight", days: 10 }];
    const edited = await ok<CalendarDto>(
      patch(made.id, { expectedVersion: 1, name: "Vale reckoning", months }),
    );
    expect(edited).toMatchObject({ name: "Vale reckoning", months, version: 2 });

    // A stale version changes nothing.
    const stale = await refused(patch(made.id, { expectedVersion: 1, name: "Lost" }), 409);
    expect(stale.error.code).toBe("version_conflict");
    expect((await list(book.id)).map((c) => c.name)).toEqual(["Vale reckoning"]);

    const audit = await db.auditEvent.findMany({
      where: { objectId: made.id },
      orderBy: [{ at: "asc" }, { id: "asc" }],
    });
    expect(audit.map((a) => a.action)).toEqual([
      "chronology.calendar_create",
      "chronology.calendar_update",
    ]);
    expect(JSON.stringify(audit)).not.toContain("Thawmoon");
  });

  it("gives each month a lasting id, kept through edits, and refuses an id listed twice", async () => {
    const book = await novel("Ember Coast");
    const made = await ok<CalendarDto>(create(book.id, VALE), 201);
    const ids = made.months.map((m) => m.id);
    expect(new Set(ids).size).toBe(3);
    const [first, second, third] = made.months;
    const edited = await ok<CalendarDto>(
      patch(made.id, {
        expectedVersion: 1,
        months: [third, { ...first, name: "Thaw" }, second, { name: "Longnight", days: 10 }],
      }),
    );
    expect(edited.months.slice(0, 3).map((m) => m.id)).toEqual([ids[2], ids[0], ids[1]]);
    expect(edited.months[1]?.name).toBe("Thaw");
    expect(edited.months[3]?.id).toMatch(/^[0-9a-f-]{36}$/);
    await refused(
      patch(made.id, { expectedVersion: 2, months: [first, { ...first, name: "Copy" }] }),
      400,
    );
  });

  it("refuses calendars that don't hold together, naming every problem, and stores nothing", async () => {
    const book = await novel("Saltmarsh Crown");
    const body = await refused(
      create(book.id, {
        name: "Broken",
        months: [
          { name: "Ash", days: 10 },
          { name: "ash", days: 12 },
        ],
        eras: [
          { name: "Dawn", label: "", startYear: 10, backward: false },
          { name: "Dusk", label: "", startYear: 5, backward: false },
        ],
      }),
      400,
    );
    expect(body.error.details?.issues?.map((i) => i.message)).toEqual([
      "Two months are called “ash”.",
      "Eras must be in order: “Dusk” starts before the era above it ends.",
    ]);
    await refused(create(book.id, { ...VALE, months: [{ name: "Long", days: 101 }] }), 400);
    await refused(create(book.id, { ...VALE, months: [] }), 400);
    await refused(create(book.id, { ...VALE, name: " " }), 400);

    const made = await ok<CalendarDto>(create(book.id, VALE), 201);
    const backward = VALE.eras.map((era) => ({ ...era, backward: true, startYear: null }));
    await refused(patch(made.id, { expectedVersion: 1, eras: backward }), 400);
    expect((await list(book.id))[0]).toMatchObject({ eras: VALE.eras, version: 1 });
    expect(await db.storyCalendar.count()).toBe(1);
  });

  it("shares a series calendar with every book of the series, and no other book", async () => {
    const series = await ok<SeriesDto>(send(seriesList.POST, {}, { title: "Harbor Lights" }), 201);
    const first = await novel("Book One", series.id);
    const second = await novel("Book Two", series.id);
    const outside = await novel("Standalone");
    const shared = await ok<CalendarDto>(create(first.id, { ...VALE, scope: "series" }), 201);
    expect(shared.scope).toEqual({ kind: "series", id: series.id, title: "Harbor Lights" });
    await ok(create(first.id, { ...VALE, name: "Book One only" }), 201);

    expect((await list(first.id)).map((c) => c.name)).toEqual(["Book One only", VALE.name]);
    expect((await list(second.id)).map((c) => c.name)).toEqual([VALE.name]);
    expect(await list(outside.id)).toEqual([]);

    const noSeries = await refused(create(outside.id, { ...VALE, scope: "series" }), 409);
    expect(JSON.stringify(noSeries)).toContain("no_series");
  });

  it("archives and restores, listing archived calendars last", async () => {
    const book = await novel("Lantern Row");
    const old = await ok<CalendarDto>(create(book.id, { ...VALE, name: "Old" }), 201);
    await ok(create(book.id, { ...VALE, name: "New" }), 201);
    const archived = await ok<CalendarDto>(patch(old.id, { expectedVersion: 1, archived: true }));
    expect(archived.archivedAt).not.toBeNull();
    expect((await list(book.id)).map((c) => c.name)).toEqual(["New", "Old"]);
    const restored = await ok<CalendarDto>(patch(old.id, { expectedVersion: 2, archived: false }));
    expect(restored).toMatchObject({ archivedAt: null, version: 3 });
    await refused(patch(old.id, { expectedVersion: 3 }), 400);
  });

  it("deletes a calendar with the current version only", async () => {
    const book = await novel("Ferry Bells");
    const made = await ok<CalendarDto>(create(book.id, VALE), 201);
    await refused(
      send(calendarItem.DELETE, { calendarId: made.id }, { expectedVersion: 7 }, "DELETE"),
      409,
    );
    await ok(
      send(calendarItem.DELETE, { calendarId: made.id }, { expectedVersion: 1 }, "DELETE"),
      204,
    );
    await refused(send(calendarItem.GET, { calendarId: made.id }, undefined, "GET"), 404);
    expect(await db.auditEvent.count({ where: { action: "chronology.calendar_delete" } })).toBe(1);
  });

  it("goes with its novel when the novel is permanently deleted", async () => {
    const book = await novel("Gone Tomorrow");
    await ok(create(book.id, VALE), 201);
    const keep = await novel("Stays");
    await ok(create(keep.id, VALE), 201);
    await ok(
      send(novelLifecycle.POST, { novelId: book.id }, { expectedVersion: 1, action: "trash" }),
    );
    // Calendars of a trashed novel are out of reach until it is restored.
    await refused(send(novelCalendars.GET, { novelId: book.id }, undefined, "GET"), 404);
    await ok(
      send(
        novelItem.DELETE,
        { novelId: book.id },
        { expectedVersion: 2, confirmTitle: "Gone Tomorrow" },
        "DELETE",
      ),
      204,
    );
    expect(await db.storyCalendar.count({ where: { novelId: book.id } })).toBe(0);
    expect(await db.storyCalendar.count({ where: { novelId: keep.id } })).toBe(1);
  });

  it("is invisible to another workspace, and refuses its changes", async () => {
    const book = await novel("Private Tides");
    const made = await ok<CalendarDto>(create(book.id, VALE), 201);
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    await refused(send(novelCalendars.GET, { novelId: book.id }, undefined, "GET", other), 404);
    await refused(send(calendarItem.GET, { calendarId: made.id }, undefined, "GET", other), 404);
    await refused(patch(made.id, { expectedVersion: 1, name: "Taken" }, other), 404);
    await refused(
      send(calendarItem.DELETE, { calendarId: made.id }, { expectedVersion: 1 }, "DELETE", other),
      404,
    );
    expect((await list(book.id))[0]).toMatchObject({ name: VALE.name, version: 1 });
  });
});
