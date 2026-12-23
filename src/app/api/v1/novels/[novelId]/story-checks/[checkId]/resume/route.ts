import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { resumeCheck } from "@/server/services/checks/checks.ts";
import { checkResumeSchema } from "@/shared/schemas/story-checks.ts";

/** Goes on with the scenes that are left. */
export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  resumeCheck(
    db,
    actor,
    idParam(params, "novelId"),
    idParam(params, "checkId"),
    await readJson(req, checkResumeSchema),
    requestId,
  ),
);
