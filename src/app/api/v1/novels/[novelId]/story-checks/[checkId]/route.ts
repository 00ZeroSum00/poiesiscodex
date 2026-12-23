import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { deleteCheck, getCheck } from "@/server/services/checks/checks.ts";

/** How far a check is, scene by scene. */
export const GET = authedRoute(async ({ actor, params }) =>
  getCheck(db, actor, idParam(params, "novelId"), idParam(params, "checkId")),
);

/** Removes the check's record; its findings stay. */
export const DELETE = authedRoute(async ({ actor, params, requestId }) =>
  deleteCheck(db, actor, idParam(params, "novelId"), idParam(params, "checkId"), requestId),
);
