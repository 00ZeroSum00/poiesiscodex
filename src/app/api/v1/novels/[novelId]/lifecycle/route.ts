import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { changeNovelLifecycle } from "@/server/services/library/novels.ts";
import { lifecycleSchema } from "@/shared/schemas/library.ts";

/** Archive, unarchive, move to trash or restore from trash. */
export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  changeNovelLifecycle(
    db,
    actor,
    idParam(params, "novelId"),
    await readJson(req, lifecycleSchema),
    {
      requestId,
    },
  ),
);
