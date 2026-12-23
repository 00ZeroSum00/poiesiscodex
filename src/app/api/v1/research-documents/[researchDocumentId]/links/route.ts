import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { setResearchLink } from "@/server/services/research/library.ts";
import { assetLinkSchema } from "@/shared/schemas/assets.ts";

/** List the document with a Codex entry or a scene (PUT), or stop listing it (DELETE). */
export const PUT = authedRoute(async ({ req, actor, params, requestId }) =>
  setResearchLink(
    db,
    actor,
    idParam(params, "researchDocumentId"),
    await readJson(req, assetLinkSchema),
    true,
    { requestId },
  ),
);

export const DELETE = authedRoute(async ({ req, actor, params, requestId }) =>
  setResearchLink(
    db,
    actor,
    idParam(params, "researchDocumentId"),
    await readJson(req, assetLinkSchema),
    false,
    { requestId },
  ),
);
