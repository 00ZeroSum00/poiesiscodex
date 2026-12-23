import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { changeEntryLifecycle } from "@/server/services/codex/entries.ts";
import { entryLifecycleSchema } from "@/shared/schemas/codex.ts";

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  changeEntryLifecycle(
    db,
    actor,
    idParam(params, "entryId"),
    await readJson(req, entryLifecycleSchema),
    { requestId },
  ),
);
