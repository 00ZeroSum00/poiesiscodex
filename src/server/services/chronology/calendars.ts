import "server-only";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound, versionConflict } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import {
  novelContext,
  ownerAccess,
  ownerFor,
  scopeDto,
  visibleFrom,
  type OwnerScope,
} from "@/server/services/codex/common.ts";
import type { ServiceContext } from "@/server/services/structure/common.ts";
import { conflict } from "@/server/services/library/common.ts";
import { calendarFromRow, eventSpan } from "@/server/services/chronology/events.ts";
import {
  calendarProblems,
  dateProblem,
  rangeProblem,
  type CalendarDefinition,
} from "@/shared/chronology/calendar.ts";
import type { CalendarCreate, CalendarDto, CalendarUpdate } from "@/shared/schemas/chronology.ts";
import type { ScopeDto } from "@/shared/schemas/codex.ts";

// Calendars the author defines for story dates (ADR-128, EXN-003). A calendar belongs to
// one novel or one series and is seen from that novel, or from every book of the series.
// Gregorian is built in and has no row.

interface CalendarRow {
  id: string;
  workspaceId: string;
  novelId: string | null;
  seriesId: string | null;
  name: string;
  months: unknown;
  eras: unknown;
  version: number;
  archivedAt: Date | null;
}

const ownerOf = (row: CalendarRow): OwnerScope => ({
  novelId: row.novelId,
  seriesId: row.seriesId,
});

function toDto(row: CalendarRow, scope: ScopeDto): CalendarDto {
  return {
    id: row.id,
    name: row.name,
    scope,
    months: monthsOf(row.months),
    eras: row.eras as CalendarDto["eras"],
    version: row.version,
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}

type StoredMonth = { id?: string | undefined; name: string; days: number };

/** Months with their ids. Months stored before ids existed are named by position. */
function monthsOf(value: unknown): CalendarDto["months"] {
  return (value as StoredMonth[]).map((month, index) => ({
    id: month.id ?? `legacy-${String(index)}`,
    name: month.name,
    days: month.days,
  }));
}

/** Gives new months an id and refuses an id listed twice (400). */
function withIds(months: StoredMonth[]): CalendarDto["months"] {
  const result = months.map((month) => ({
    id: month.id ?? newId(),
    name: month.name,
    days: month.days,
  }));
  if (new Set(result.map((month) => month.id)).size !== result.length)
    throw new ApiError("invalid_request", "A month is listed twice.", {
      details: { issues: [{ path: "months", message: "A month is listed twice." }] },
    });
  return result;
}

/** Refuses a calendar that doesn't hold together, naming every problem (400). */
function assertUsable(def: CalendarDefinition): void {
  const problems = calendarProblems(def);
  if (problems.length === 0) return;
  throw new ApiError("invalid_request", problems[0] ?? "This calendar can't be used.", {
    details: { issues: problems.map((message) => ({ path: "calendar", message })) },
  });
}

/** Serialises calendar changes within one novel or series. */
async function lockCalendars(tx: Tx, owner: OwnerScope): Promise<void> {
  const key = owner.novelId ? `novel:${owner.novelId}` : `series:${owner.seriesId ?? ""}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`poiesis.calendars:${key}`}))`;
}

/** Exclusive lock on one calendar: events using it wait (see events.ts, lock order). */
async function lockCalendarRow(tx: Tx, id: string): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "StoryCalendar" WHERE id = ${id}::uuid FOR UPDATE`;
}

/**
 * After months or eras change: dates follow their month by its id (a moved or renamed month
 * keeps its events). Every event using the calendar (archived and trashed ones too) must
 * still have a valid date, or nothing is saved (409 naming them). Otherwise events whose
 * month moved get the new month number and a new version, and every sort position is
 * recomputed, all in the same transaction.
 */
async function resortEvents(
  tx: Tx,
  id: string,
  name: string,
  before: CalendarDto["months"],
  def: { months: CalendarDto["months"]; eras: CalendarDefinition["eras"] },
) {
  const calendar = calendarFromRow({ id, name, months: def.months, eras: def.eras });
  const moved = (month: number | null): number | null | undefined => {
    if (month === null) return null;
    const monthId = before[month - 1]?.id;
    const index = def.months.findIndex((m) => m.id === monthId);
    return index < 0 ? undefined : index + 1;
  };
  const events = await tx.storyEvent.findMany({
    where: { calendarId: id },
    orderBy: [{ title: "asc" }, { id: "asc" }],
  });
  const broken: { id: string; title: string; problem: string }[] = [];
  const plans: {
    id: string;
    startMonth: number | null;
    endMonth: number | null;
    changed: boolean;
    first: bigint;
    last: bigint;
    sortChanged: boolean;
  }[] = [];
  for (const event of events) {
    const startMonth = moved(event.startMonth);
    const endMonth = event.endYear === null ? null : moved(event.endMonth);
    if (startMonth === undefined || endMonth === undefined) {
      broken.push({ id: event.id, title: event.title, problem: "Its month would be removed." });
      continue;
    }
    const start = { year: event.startYear, month: startMonth, day: event.startDay };
    const end =
      event.endYear === null ? null : { year: event.endYear, month: endMonth, day: event.endDay };
    const problem =
      dateProblem(calendar, start) ?? (end ? rangeProblem(calendar, start, end) : null);
    if (problem) {
      broken.push({ id: event.id, title: event.title, problem });
      continue;
    }
    const span = eventSpan(calendar, start, end);
    plans.push({
      id: event.id,
      startMonth,
      endMonth,
      changed: startMonth !== event.startMonth || endMonth !== event.endMonth,
      first: span.first,
      last: span.last,
      sortChanged: span.first !== event.sortFirst || span.last !== event.sortLast,
    });
  }
  if (broken.length > 0) {
    const names = broken
      .slice(0, 3)
      .map((event) => `“${event.title}”`)
      .join(", ");
    const more = broken.length > 3 ? ` and ${String(broken.length - 3)} more` : "";
    throw conflict(
      `This change would leave ${String(broken.length)} ${broken.length === 1 ? "event" : "events"} with a date the calendar no longer has: ${names}${more}. Change those dates first.`,
      "dates_invalid",
      { events: broken.slice(0, 20), count: broken.length },
    );
  }
  for (const plan of plans) {
    if (!plan.changed && !plan.sortChanged) continue;
    await tx.storyEvent.update({
      where: { id: plan.id },
      data: {
        sortFirst: plan.first,
        sortLast: plan.last,
        ...(plan.changed
          ? { startMonth: plan.startMonth, endMonth: plan.endMonth, version: { increment: 1 } }
          : {}),
      },
    });
  }
}

/** Calendars seen from a novel: its own, then its series'; archived ones last. */
export async function listCalendars(
  client: Db,
  actor: Actor,
  novelId: string,
): Promise<CalendarDto[]> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const rows = await client.storyCalendar.findMany({
    where: visibleFrom(novel),
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const rank = (row: CalendarRow) => (row.archivedAt ? 2 : 0) + (row.seriesId ? 1 : 0);
  return rows
    .sort((a, b) => rank(a) - rank(b))
    .map((row) => toDto(row, scopeDto(novel, ownerOf(row))));
}

export async function createCalendar(
  client: Db,
  actor: Actor,
  novelId: string,
  input: CalendarCreate,
  context: ServiceContext = {},
): Promise<CalendarDto> {
  assertUsable(input);
  const id = newId();
  return client.$transaction(async (tx) => {
    const novel = await novelContext(tx, actor, novelId, "library.write");
    const owner = ownerFor(novel, input.scope);
    await lockCalendars(tx, owner);
    const row = await tx.storyCalendar.create({
      data: {
        id,
        workspaceId: novel.workspaceId,
        novelId: owner.novelId,
        seriesId: owner.seriesId,
        name: input.name,
        months: withIds(input.months),
        eras: input.eras,
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "chronology.calendar_create",
      objectType: "story_calendar",
      objectId: id,
      requestId: context.requestId,
      metadata: {
        novelId: owner.novelId,
        seriesId: owner.seriesId,
        months: input.months.length,
        eras: input.eras.length,
      },
    });
    return toDto(row, scopeDto(novel, owner));
  });
}

async function loadCalendar(
  client: Db | Tx,
  actor: Actor,
  id: string,
  action: "library.read" | "library.write",
): Promise<{ row: CalendarRow; scope: ScopeDto }> {
  const row = await client.storyCalendar.findUnique({ where: { id } });
  if (!row) throw notFound();
  const scope = await ownerAccess(client, actor, row.workspaceId, ownerOf(row), action);
  return { row, scope };
}

export async function getCalendar(client: Db, actor: Actor, id: string): Promise<CalendarDto> {
  const { row, scope } = await loadCalendar(client, actor, id, "library.read");
  return toDto(row, scope);
}

export async function updateCalendar(
  client: Db,
  actor: Actor,
  id: string,
  input: CalendarUpdate,
  context: ServiceContext = {},
): Promise<CalendarDto> {
  return client.$transaction(async (tx) => {
    const { row, scope } = await loadCalendar(tx, actor, id, "library.write");
    await lockCalendars(tx, ownerOf(row));
    const current = await tx.storyCalendar.findUnique({ where: { id } });
    if (!current) throw notFound();
    if (current.version !== input.expectedVersion) throw versionConflict(current.version);
    const definition: { months: CalendarDto["months"]; eras: CalendarDto["eras"] } = {
      months: input.months ? withIds(input.months) : monthsOf(current.months),
      eras: input.eras ?? (current.eras as CalendarDto["eras"]),
    };
    if (input.months || input.eras) {
      assertUsable(definition);
      await lockCalendarRow(tx, id);
      await resortEvents(tx, id, input.name ?? current.name, monthsOf(current.months), {
        months: definition.months,
        eras: definition.eras,
      });
    }
    const archivedAt =
      input.archived === undefined
        ? current.archivedAt
        : input.archived
          ? (current.archivedAt ?? context.now ?? new Date())
          : null;
    const updated = await tx.storyCalendar.update({
      where: { id },
      data: {
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.months ? { months: definition.months } : {}),
        ...(input.eras ? { eras: input.eras } : {}),
        archivedAt,
        version: { increment: 1 },
      },
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "chronology.calendar_update",
      objectType: "story_calendar",
      objectId: id,
      requestId: context.requestId,
      metadata: {
        renamed: input.name !== undefined,
        months: input.months?.length ?? null,
        eras: input.eras?.length ?? null,
        archived: input.archived ?? null,
      },
    });
    return toDto(updated, scope);
  });
}

/** Deletes a calendar no event uses (409 otherwise: archive it, or move the events). */
export async function deleteCalendar(
  client: Db,
  actor: Actor,
  id: string,
  input: { expectedVersion: number },
  context: ServiceContext = {},
): Promise<void> {
  await client.$transaction(async (tx) => {
    const { row } = await loadCalendar(tx, actor, id, "library.write");
    await lockCalendars(tx, ownerOf(row));
    const current = await tx.storyCalendar.findUnique({ where: { id } });
    if (!current) throw notFound();
    if (current.version !== input.expectedVersion) throw versionConflict(current.version);
    await lockCalendarRow(tx, id);
    const used = await tx.storyEvent.count({ where: { calendarId: id } });
    if (used > 0)
      throw conflict(
        `${String(used)} ${used === 1 ? "event uses" : "events use"} this calendar, including any in the trash. Archive the calendar instead, or move those events to another calendar first.`,
        "calendar_in_use",
        { count: used },
      );
    await tx.storyCalendar.delete({ where: { id } });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "chronology.calendar_delete",
      objectType: "story_calendar",
      objectId: id,
      requestId: context.requestId,
      metadata: { novelId: row.novelId, seriesId: row.seriesId },
    });
  });
}
