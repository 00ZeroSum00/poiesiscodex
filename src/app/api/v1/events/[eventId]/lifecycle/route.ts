import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { changeEventLifecycle } from "@/server/services/chronology/events.ts";
import { eventLifecycleSchema } from "@/shared/schemas/chronology.ts";

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  changeEventLifecycle(
    db,
    actor,
    idParam(params, "eventId"),
    await readJson(req, eventLifecycleSchema),
    { requestId },
  ),
);
