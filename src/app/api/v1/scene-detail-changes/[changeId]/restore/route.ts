import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { restoreDetailChange } from "@/server/services/structure/structure.ts";
import { sceneDetailRestoreSchema } from "@/shared/schemas/structure.ts";

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  restoreDetailChange(
    db,
    actor,
    idParam(params, "changeId"),
    await readJson(req, sceneDetailRestoreSchema),
    { requestId },
  ),
);
