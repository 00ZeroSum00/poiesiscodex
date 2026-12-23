import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { restoreRevision } from "@/server/services/manuscript/revisions.ts";
import { restoreSchema } from "@/shared/schemas/manuscript.ts";

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  restoreRevision(db, actor, idParam(params, "revisionId"), await readJson(req, restoreSchema), {
    requestId,
  }),
);
