import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, json, readJson } from "@/server/http/api.ts";
import { listChecks, startCheck } from "@/server/services/checks/checks.ts";
import { checkStartSchema } from "@/shared/schemas/story-checks.ts";

/** The novel's story checks, newest first. */
export const GET = authedRoute(async ({ actor, params }) =>
  listChecks(db, actor, idParam(params, "novelId")),
);

/** Starts one from a preview the author has seen. */
export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  json(
    await startCheck(
      db,
      actor,
      idParam(params, "novelId"),
      await readJson(req, checkStartSchema),
      requestId,
    ),
    { status: 201 },
  ),
);
