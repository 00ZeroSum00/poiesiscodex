import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { getLibraryAsset, updateLibraryAsset } from "@/server/services/assets/library.ts";
import { libraryAssetUpdateSchema } from "@/shared/schemas/assets.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getLibraryAsset(db, actor, idParam(params, "libraryAssetId")),
);

/** Title, caption, alt text, folder, tags and map flag, with the version shown. */
export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateLibraryAsset(
    db,
    actor,
    idParam(params, "libraryAssetId"),
    await readJson(req, libraryAssetUpdateSchema),
    { requestId },
  ),
);
