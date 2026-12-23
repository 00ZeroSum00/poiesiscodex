import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { researchLifecycle } from "@/server/services/research/library.ts";
import { researchLifecycleSchema } from "@/shared/schemas/research.ts";

/** Archive, unarchive, move to the trash or restore. Permanent deletion is /purge. */
export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  researchLifecycle(
    db,
    actor,
    idParam(params, "researchDocumentId"),
    await readJson(req, researchLifecycleSchema),
    { requestId },
  ),
);
