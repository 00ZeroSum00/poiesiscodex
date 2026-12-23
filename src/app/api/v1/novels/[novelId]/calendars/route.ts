import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createCalendar, listCalendars } from "@/server/services/chronology/calendars.ts";
import { calendarCreateSchema } from "@/shared/schemas/chronology.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  listCalendars(db, actor, idParam(params, "novelId")),
);

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await createCalendar(
        db,
        actor,
        idParam(params, "novelId"),
        await readJson(req, calendarCreateSchema),
        { requestId },
      ),
      { status: 201 },
    ),
  { idempotent: true },
);
