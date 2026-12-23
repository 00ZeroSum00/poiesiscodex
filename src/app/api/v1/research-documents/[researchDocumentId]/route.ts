import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { getResearch, updateResearch } from "@/server/services/research/library.ts";
import { researchUpdateSchema } from "@/shared/schemas/research.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getResearch(db, actor, idParam(params, "researchDocumentId")),
);

/** Citation details, notes and the AI setting, with the version shown. */
export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateResearch(
    db,
    actor,
    idParam(params, "researchDocumentId"),
    await readJson(req, researchUpdateSchema),
    { requestId },
  ),
);
