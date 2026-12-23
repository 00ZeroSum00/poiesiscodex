import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { getEvent, updateEvent } from "@/server/services/chronology/events.ts";
import { eventUpdateSchema } from "@/shared/schemas/chronology.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getEvent(db, actor, idParam(params, "eventId")),
);

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateEvent(db, actor, idParam(params, "eventId"), await readJson(req, eventUpdateSchema), {
    requestId,
  }),
);
