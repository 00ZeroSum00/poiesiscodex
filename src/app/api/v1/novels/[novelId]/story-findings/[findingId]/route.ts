import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { markFinding } from "@/server/services/checks/findings.ts";
import { findingUpdateSchema } from "@/shared/schemas/story-checks.ts";

/** Marks one: to fix, dismissed, resolved, or open again. */
export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  markFinding(
    db,
    actor,
    idParam(params, "novelId"),
    idParam(params, "findingId"),
    await readJson(req, findingUpdateSchema),
    requestId,
  ),
);
