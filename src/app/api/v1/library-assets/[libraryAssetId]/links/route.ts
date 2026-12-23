import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { setLibraryAssetLink } from "@/server/services/assets/library.ts";
import { assetLinkSchema } from "@/shared/schemas/assets.ts";

/** Show the image with a Codex entry or a scene (PUT), or stop showing it (DELETE). */
export const PUT = authedRoute(async ({ req, actor, params, requestId }) =>
  setLibraryAssetLink(
    db,
    actor,
    idParam(params, "libraryAssetId"),
    await readJson(req, assetLinkSchema),
    true,
    { requestId },
  ),
);

export const DELETE = authedRoute(async ({ req, actor, params, requestId }) =>
  setLibraryAssetLink(
    db,
    actor,
    idParam(params, "libraryAssetId"),
    await readJson(req, assetLinkSchema),
    false,
    { requestId },
  ),
);
