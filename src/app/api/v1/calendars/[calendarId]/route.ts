import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import {
  deleteCalendar,
  getCalendar,
  updateCalendar,
} from "@/server/services/chronology/calendars.ts";
import { calendarDeleteSchema, calendarUpdateSchema } from "@/shared/schemas/chronology.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getCalendar(db, actor, idParam(params, "calendarId")),
);

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateCalendar(
    db,
    actor,
    idParam(params, "calendarId"),
    await readJson(req, calendarUpdateSchema),
    { requestId },
  ),
);

export const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
  await deleteCalendar(
    db,
    actor,
    idParam(params, "calendarId"),
    await readJson(req, calendarDeleteSchema),
    { requestId },
  );
  return new Response(null, { status: 204 });
});
