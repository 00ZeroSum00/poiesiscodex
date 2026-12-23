import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson, readQuery } from "@/server/http/api.ts";
import { createEvent, listEvents } from "@/server/services/chronology/events.ts";
import { eventCreateSchema, eventListQuerySchema } from "@/shared/schemas/chronology.ts";

export const GET = authedRoute(async ({ req, actor, params }) =>
  listEvents(db, actor, idParam(params, "novelId"), readQuery(req, eventListQuerySchema)),
);

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await createEvent(
        db,
        actor,
        idParam(params, "novelId"),
        await readJson(req, eventCreateSchema),
        {
          requestId,
        },
      ),
      { status: 201 },
    ),
  { idempotent: true },
);
