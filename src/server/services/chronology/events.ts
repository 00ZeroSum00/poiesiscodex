import "server-only";
import type { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import {
  novelContext,
  ownerAccess,
  ownerFor,
  visibleFrom,
  type NovelContext,
  type OwnerScope,
} from "@/server/services/codex/common.ts";
import { conflict } from "@/server/services/library/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import {
  GREGORIAN,
  dateProblem,
  dateSpan,
  formatDate,
  formatRange,
  rangeProblem,
  type Calendar,
  type StoryDate,
} from "@/shared/chronology/calendar.ts";
import type {
  EventCreate,
  EventDto,
  EventLifecycle,
  EventListQuery,
  EventUpdate,
  StoryDateInput,
} from "@/shared/schemas/chronology.ts";
import type { ScopeDto } from "@/shared/schemas/codex.ts";
import type { LabelColor } from "@/shared/schemas/structure.ts";

// Story events (P14-02, ADR-128, EXN-003): things that happen in the story's world at a date
// in story time. An event's order comes from its date alone, never from the manuscript, so
// moving scenes changes nothing here. An event belongs to one novel or one series, uses the
// Gregorian calendar or one visible from its owner, and is linked to Codex entries and scenes
// its owner can see.

// ----- Rows and DTOs --------------------------------------------------------------------------

const EVENT_INCLUDE = {
  calendar: true,
  novel: { select: { title: true, seriesId: true } },
  series: { select: { title: true } },
  links: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: {
      entry: {
        select: {
          id: true,
          name: true,
          type: true,
          novelId: true,
          archivedAt: true,
          deletedAt: true,
        },
      },
      scene: { select: { id: true, title: true, novelId: true, archivedAt: true } },
    },
  },
} satisfies Prisma.StoryEventInclude;

type EventRow = Prisma.StoryEventGetPayload<{ include: typeof EVENT_INCLUDE }>;

interface CalendarRow {
  id: string;
  name: string;
  months: unknown;
  eras: unknown;
}

/** A stored calendar as the date engine uses it. */
export function calendarFromRow(row: CalendarRow): Calendar {
  return {
    id: row.id,
    name: row.name,
    gregorian: false,
    months: row.months as Calendar["months"],
    eras: row.eras as Calendar["eras"],
  };
}

const calendarOf = (row: { calendar: CalendarRow | null }): Calendar =>
  row.calendar ? calendarFromRow(row.calendar) : GREGORIAN;

const ownerOf = (row: { novelId: string | null; seriesId: string | null }): OwnerScope => ({
  novelId: row.novelId,
  seriesId: row.seriesId,
});

const startOf = (row: {
  startYear: number;
  startMonth: number | null;
  startDay: number | null;
}): StoryDate => ({ year: row.startYear, month: row.startMonth, day: row.startDay });

function endOf(row: {
  endYear: number | null;
  endMonth: number | null;
  endDay: number | null;
}): StoryDate | null {
  return row.endYear === null ? null : { year: row.endYear, month: row.endMonth, day: row.endDay };
}

function scopeOf(row: EventRow): ScopeDto {
  return row.novelId
    ? { kind: "novel", id: row.novelId, title: row.novel?.title ?? "" }
    : { kind: "series", id: row.seriesId ?? "", title: row.series?.title ?? "" };
}

function toDto(row: EventRow): EventDto {
  const calendar = calendarOf(row);
  const start = startOf(row);
  const end = endOf(row);
  return {
    id: row.id,
    scope: scopeOf(row),
    title: row.title,
    notes: row.notes,
    kind: row.kind,
    calendarId: row.calendarId,
    calendarName: calendar.name,
    start,
    end,
    certainty: row.certainty,
    color: row.color as LabelColor | null,
    when: formatRange(calendar, start, end, row.certainty),
    sortFirst: Number(row.sortFirst),
    sortLast: Number(row.sortLast),
    entries: row.links.flatMap((link) =>
      link.entry
        ? [
            {
              id: link.entry.id,
              name: link.entry.name,
              type: link.entry.type,
              novelId: link.entry.novelId,
              available: !link.entry.archivedAt && !link.entry.deletedAt,
            },
          ]
        : [],
    ),
    scenes: row.links.flatMap((link) =>
      link.scene
        ? [
            {
              id: link.scene.id,
              title: link.scene.title,
              novelId: link.scene.novelId,
              available: !link.scene.archivedAt,
            },
          ]
        : [],
    ),
    version: row.version,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    deletedAt: row.deletedAt?.toISOString() ?? null,
  };
}

/** Order within one calendar: by date, then title; Gregorian first, then calendars by name. */
function compareEvents(a: EventDto, b: EventDto): number {
  if (a.calendarId !== b.calendarId) {
    if (a.calendarId === null) return -1;
    if (b.calendarId === null) return 1;
    return a.calendarName.localeCompare(b.calendarName) || a.calendarId.localeCompare(b.calendarId);
  }
  return (
    a.sortFirst - b.sortFirst ||
    a.sortLast - b.sortLast ||
    a.title.localeCompare(b.title) ||
    a.id.localeCompare(b.id)
  );
}

// ----- Checks --------------------------------------------------------------------------------

interface EventOwner {
  workspaceId: string;
  novelId: string | null;
  seriesId: string | null;
  /** For a novel's event: the novel's series, whose calendars and entries it can also use. */
  novelSeriesId: string | null;
}

function invalidDate(path: string, message: string): ApiError {
  return new ApiError("invalid_request", message, { details: { issues: [{ path, message }] } });
}

/** The span of a valid date or range in its calendar; 400 naming the problem otherwise. */
export function eventSpan(
  calendar: Calendar,
  start: StoryDateInput,
  end: StoryDateInput | null,
): { first: bigint; last: bigint } {
  const startProblem = dateProblem(calendar, start);
  if (startProblem) throw invalidDate("start", startProblem);
  if (end) {
    const endProblem = dateProblem(calendar, end);
    if (endProblem) throw invalidDate("end", endProblem);
    const problem = rangeProblem(calendar, start, end);
    if (problem) throw invalidDate("end", problem);
  }
  const first = dateSpan(calendar, start).first;
  const last = dateSpan(calendar, end ?? start).last;
  return { first: BigInt(first), last: BigInt(last) };
}

/** The calendar an event may use: Gregorian, or a live one its owner can see. */
async function usableCalendar(
  tx: Tx,
  owner: EventOwner,
  calendarId: string | null,
  choosing: boolean,
): Promise<{ calendar: Calendar; id: string | null }> {
  if (calendarId === null) return { calendar: GREGORIAN, id: null };
  const row = await tx.storyCalendar.findFirst({
    where: { id: calendarId, workspaceId: owner.workspaceId },
  });
  if (!row) throw notFound();
  const visible =
    (owner.novelId !== null && row.novelId === owner.novelId) ||
    (row.seriesId !== null && row.seriesId === (owner.seriesId ?? owner.novelSeriesId));
  if (!visible) throw conflict("That calendar belongs to another novel or series.", "out_of_scope");
  if (choosing && row.archivedAt)
    throw conflict("That calendar is archived. Restore it to use it.", "calendar_archived");
  return { calendar: calendarFromRow(row), id: row.id };
}

/** Checks an entry or scene the event may be linked to, and returns the link's target. */
async function linkTarget(
  tx: Tx,
  actor: Actor,
  owner: EventOwner,
  target: { entryId: string } | { sceneId: string },
): Promise<{ entryId: string } | { sceneId: string; novelId: string }> {
  const series = owner.seriesId ?? owner.novelSeriesId;
  if ("entryId" in target) {
    const entry = await tx.codexEntry.findFirst({
      where: { id: target.entryId, workspaceId: owner.workspaceId, deletedAt: null },
      select: {
        id: true,
        novelId: true,
        seriesId: true,
        novel: { select: { seriesId: true, deletedAt: true } },
        series: { select: { deletedAt: true } },
      },
    });
    if (!entry || entry.novel?.deletedAt || entry.series?.deletedAt) throw notFound();
    assertCan(
      actor,
      "library.write",
      entry.novelId
        ? { type: "novel", id: entry.novelId, workspaceId: owner.workspaceId }
        : { type: "series", id: entry.seriesId ?? "", workspaceId: owner.workspaceId },
    );
    const visible = owner.novelId
      ? entry.novelId === owner.novelId || (series !== null && entry.seriesId === series)
      : series !== null && (entry.seriesId === series || entry.novel?.seriesId === series);
    if (!visible) throw conflict("That entry belongs to another novel or series.", "out_of_scope");
    return { entryId: entry.id };
  }
  const scene = await tx.scene.findFirst({
    where: { id: target.sceneId, workspaceId: owner.workspaceId },
    select: { id: true, novelId: true, novel: { select: { seriesId: true, deletedAt: true } } },
  });
  if (!scene || scene.novel.deletedAt) throw notFound();
  assertCan(actor, "library.write", {
    type: "novel",
    id: scene.novelId,
    workspaceId: owner.workspaceId,
  });
  const visible = owner.novelId
    ? scene.novelId === owner.novelId
    : series !== null && scene.novel.seriesId === series;
  if (!visible) throw conflict("That scene belongs to another novel or series.", "out_of_scope");
  return { sceneId: scene.id, novelId: scene.novelId };
}

/**
 * Makes the event's links exactly these entries and scenes. Links it already has are kept
 * as they are; only new ones are checked (an entry trashed since stays linked until removed).
 */
async function setLinks(
  tx: Tx,
  actor: Actor,
  owner: EventOwner,
  eventId: string,
  entryIds: string[] | undefined,
  sceneIds: string[] | undefined,
): Promise<boolean> {
  const existing = await tx.storyEventLink.findMany({ where: { eventId } });
  let changed = false;
  const sync = async (kind: "entryId" | "sceneId", wanted: string[]) => {
    const have = existing.filter((link) => link[kind] !== null);
    const remove = have.filter((link) => !wanted.includes(link[kind] ?? ""));
    if (remove.length > 0) {
      await tx.storyEventLink.deleteMany({ where: { id: { in: remove.map((l) => l.id) } } });
      changed = true;
    }
    for (const id of wanted) {
      if (have.some((link) => link[kind] === id)) continue;
      const target = await linkTarget(
        tx,
        actor,
        owner,
        kind === "entryId" ? { entryId: id } : { sceneId: id },
      );
      await tx.storyEventLink.create({
        data: { id: newId(), workspaceId: owner.workspaceId, eventId, ...target },
      });
      changed = true;
    }
  };
  if (entryIds) await sync("entryId", entryIds);
  if (sceneIds) await sync("sceneId", sceneIds);
  return changed;
}

async function loadEvent(
  client: Db | Tx,
  actor: Actor,
  id: string,
  action: "library.read" | "library.write",
): Promise<EventRow> {
  const row = await client.storyEvent.findUnique({ where: { id }, include: EVENT_INCLUDE });
  if (!row) throw notFound();
  await ownerAccess(client, actor, row.workspaceId, ownerOf(row), action);
  return row;
}

const ownerFromRow = (row: EventRow): EventOwner => ({
  workspaceId: row.workspaceId,
  novelId: row.novelId,
  seriesId: row.seriesId,
  novelSeriesId: row.novel?.seriesId ?? null,
});

// ----- Reading --------------------------------------------------------------------------------

/** Events seen from a novel (its own and its series'), in story-time order per calendar. */
export async function listEvents(
  client: Db,
  actor: Actor,
  novelId: string,
  query: EventListQuery,
): Promise<EventDto[]> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const where: Prisma.StoryEventWhereInput = {
    ...visibleFrom(novel),
    ...(query.show === "trash"
      ? { deletedAt: { not: null } }
      : query.show === "archived"
        ? { deletedAt: null, archivedAt: { not: null } }
        : { deletedAt: null, archivedAt: null }),
    ...(query.calendar === undefined
      ? {}
      : { calendarId: query.calendar === "gregorian" ? null : query.calendar }),
    ...(query.kind ? { kind: query.kind } : {}),
    ...(query.certainty ? { certainty: query.certainty } : {}),
    ...(query.entryId || query.sceneId
      ? {
          AND: [
            ...(query.entryId ? [{ links: { some: { entryId: query.entryId } } }] : []),
            ...(query.sceneId ? [{ links: { some: { sceneId: query.sceneId } } }] : []),
          ],
        }
      : {}),
  };
  const rows = await client.storyEvent.findMany({ where, include: EVENT_INCLUDE });
  return rows.map(toDto).sort(compareEvents);
}

export async function getEvent(client: Db, actor: Actor, id: string): Promise<EventDto> {
  return toDto(await loadEvent(client, actor, id, "library.read"));
}

// ----- Changing -------------------------------------------------------------------------------

export async function createEvent(
  client: Db,
  actor: Actor,
  novelId: string,
  input: EventCreate,
  context: ServiceContext = {},
): Promise<EventDto> {
  const id = newId();
  return client.$transaction(async (tx) => {
    const novel = await novelContext(tx, actor, novelId, "library.write");
    const scope = ownerFor(novel, input.scope);
    const owner: EventOwner = {
      workspaceId: novel.workspaceId,
      ...scope,
      novelSeriesId: scope.novelId ? novel.seriesId : null,
    };
    await shareCalendars(tx, [input.calendarId]);
    const { calendar, id: calendarId } = await usableCalendar(tx, owner, input.calendarId, true);
    const span = eventSpan(calendar, input.start, input.end);
    await tx.storyEvent.create({
      data: {
        id,
        workspaceId: novel.workspaceId,
        novelId: scope.novelId,
        seriesId: scope.seriesId,
        calendarId,
        title: input.title,
        notes: input.notes,
        kind: input.kind,
        startYear: input.start.year,
        startMonth: input.start.month,
        startDay: input.start.day,
        endYear: input.end?.year ?? null,
        endMonth: input.end?.month ?? null,
        endDay: input.end?.day ?? null,
        certainty: input.certainty,
        color: input.color,
        sortFirst: span.first,
        sortLast: span.last,
      },
    });
    await setLinks(tx, actor, owner, id, input.entryIds, input.sceneIds);
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "chronology.event_create",
      objectType: "story_event",
      objectId: id,
      requestId: context.requestId,
      metadata: {
        novelId: scope.novelId,
        seriesId: scope.seriesId,
        kind: input.kind,
        calendar: calendarId === null ? "gregorian" : "custom",
        entries: input.entryIds.length,
        scenes: input.sceneIds.length,
      },
    });
    return toDto(await tx.storyEvent.findUniqueOrThrow({ where: { id }, include: EVENT_INCLUDE }));
  });
}

/**
 * Lock order (ADR-128): calendars before events. Events hold their calendars with a shared
 * lock while computing dates; a calendar edit takes it exclusively and then re-sorts its
 * events, so neither sees the other half-done and they cannot deadlock.
 */
async function shareCalendars(tx: Tx, ids: (string | null | undefined)[]): Promise<void> {
  const wanted = [...new Set(ids.filter((id): id is string => typeof id === "string"))].sort();
  for (const id of wanted)
    await tx.$queryRaw`SELECT 1 FROM "StoryCalendar" WHERE id = ${id}::uuid FOR SHARE`;
}

/** Locks an event after its calendars; the version check catches a calendar changed between. */
async function lockEvent(tx: Tx, id: string, calendarIds: (string | null)[] = []): Promise<void> {
  const current = await tx.storyEvent.findUnique({ where: { id }, select: { calendarId: true } });
  await shareCalendars(tx, [current?.calendarId, ...calendarIds]);
  await tx.$queryRaw`SELECT 1 FROM "StoryEvent" WHERE id = ${id}::uuid FOR UPDATE`;
}

export async function updateEvent(
  client: Db,
  actor: Actor,
  id: string,
  input: EventUpdate,
  context: ServiceContext = {},
): Promise<EventDto> {
  return client.$transaction(async (tx) => {
    await lockEvent(tx, id, input.calendarId ? [input.calendarId] : []);
    const row = await loadEvent(tx, actor, id, "library.write");
    if (row.version !== input.expectedVersion) throw versionConflict(row.version);
    if (row.deletedAt)
      throw conflict("Restore this event from the trash before changing it.", "in_trash");
    const owner = ownerFromRow(row);
    const calendarChanged = input.calendarId !== undefined && input.calendarId !== row.calendarId;
    const { calendar, id: calendarId } = calendarChanged
      ? await usableCalendar(tx, owner, input.calendarId ?? null, true)
      : { calendar: calendarOf(row), id: row.calendarId };
    const start = input.start ?? startOf(row);
    const end = input.end === undefined ? endOf(row) : input.end;
    const span = eventSpan(calendar, start, end);
    const linksChanged = await setLinks(tx, actor, owner, id, input.entryIds, input.sceneIds);
    await tx.storyEvent.update({
      where: { id },
      data: {
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.notes === undefined ? {} : { notes: input.notes }),
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.certainty === undefined ? {} : { certainty: input.certainty }),
        ...(input.color === undefined ? {} : { color: input.color }),
        calendarId,
        startYear: start.year,
        startMonth: start.month,
        startDay: start.day,
        endYear: end?.year ?? null,
        endMonth: end?.month ?? null,
        endDay: end?.day ?? null,
        sortFirst: span.first,
        sortLast: span.last,
        version: { increment: 1 },
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "chronology.event_update",
      objectType: "story_event",
      objectId: id,
      requestId: context.requestId,
      metadata: {
        dated: input.start !== undefined || input.end !== undefined || calendarChanged,
        links: linksChanged,
      },
    });
    return toDto(await tx.storyEvent.findUniqueOrThrow({ where: { id }, include: EVENT_INCLUDE }));
  });
}

export async function changeEventLifecycle(
  client: Db,
  actor: Actor,
  id: string,
  input: EventLifecycle,
  context: ServiceContext = {},
): Promise<EventDto> {
  const now = context.now ?? new Date();
  return client.$transaction(async (tx) => {
    await lockEvent(tx, id);
    const row = await loadEvent(tx, actor, id, "library.write");
    if (row.version !== input.expectedVersion) throw versionConflict(row.version);
    await tx.storyEvent.update({
      where: { id },
      data: {
        ...(input.action === "archive" ? { archivedAt: row.archivedAt ?? now } : {}),
        ...(input.action === "unarchive" ? { archivedAt: null } : {}),
        ...(input.action === "trash" ? { deletedAt: row.deletedAt ?? now } : {}),
        ...(input.action === "restore" ? { deletedAt: null } : {}),
        version: { increment: 1 },
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "chronology.event_lifecycle",
      objectType: "story_event",
      objectId: id,
      requestId: context.requestId,
      metadata: { lifecycle: input.action },
    });
    return toDto(await tx.storyEvent.findUniqueOrThrow({ where: { id }, include: EVENT_INCLUDE }));
  });
}

/** For permanent deletion (history/purge.ts): the event, its owner checked for purge. */
export async function eventForPurge(tx: Tx, actor: Actor, id: string) {
  const row = await tx.storyEvent.findUnique({
    where: { id },
    select: {
      title: true,
      version: true,
      workspaceId: true,
      novelId: true,
      seriesId: true,
      deletedAt: true,
      links: { select: { entryId: true, sceneId: true } },
    },
  });
  if (!row) throw notFound();
  await ownerAccess(tx, actor, row.workspaceId, ownerOf(row), "library.purge");
  return row;
}

// ----- Life years (P14-08) ---------------------------------------------------------------------

/**
 * Birth and death years of the given entries, from the live birth and death events a novel
 * can see that link to them ("1850", "c. 312 TA"). With several, the earliest wins (Gregorian
 * before custom calendars, as the Chronology orders them).
 */
export async function lifeYearsFor(
  client: Db,
  novel: NovelContext,
  entryIds: string[],
): Promise<Map<string, { born: string | null; died: string | null }>> {
  const out = new Map<string, { born: string | null; died: string | null }>();
  if (entryIds.length === 0) return out;
  const rows = await client.storyEvent.findMany({
    where: {
      ...visibleFrom(novel),
      deletedAt: null,
      archivedAt: null,
      kind: { in: ["birth", "death"] },
      links: { some: { entryId: { in: entryIds } } },
    },
    include: { calendar: true, links: { select: { entryId: true } } },
  });
  rows.sort(
    (a, b) =>
      (a.calendar === null ? 0 : 1) - (b.calendar === null ? 0 : 1) ||
      (a.calendar?.name ?? "").localeCompare(b.calendar?.name ?? "") ||
      Number(a.sortFirst - b.sortFirst) ||
      a.id.localeCompare(b.id),
  );
  const wanted = new Set(entryIds);
  for (const row of rows) {
    const year = formatDate(
      calendarOf(row),
      { year: row.startYear, month: null, day: null },
      row.certainty,
    );
    for (const { entryId } of row.links) {
      if (!entryId || !wanted.has(entryId)) continue;
      const life = out.get(entryId) ?? { born: null, died: null };
      if (row.kind === "birth" && life.born === null) life.born = year;
      if (row.kind === "death" && life.died === null) life.died = year;
      out.set(entryId, life);
    }
  }
  return out;
}
