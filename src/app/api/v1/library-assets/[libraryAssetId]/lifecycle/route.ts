import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { libraryAssetLifecycle } from "@/server/services/assets/library.ts";
import { libraryAssetLifecycleSchema } from "@/shared/schemas/assets.ts";

/** Archive, unarchive, move to the trash or restore. Permanent deletion is /purge. */
export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  libraryAssetLifecycle(
    db,
    actor,
    idParam(params, "libraryAssetId"),
    await readJson(req, libraryAssetLifecycleSchema),
    { requestId },
  ),
);
