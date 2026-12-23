import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { pauseCheck } from "@/server/services/checks/checks.ts";

/** Stops a check now; it can go on later. */
export const POST = authedRoute(async ({ actor, params, requestId }) =>
  pauseCheck(db, actor, idParam(params, "novelId"), idParam(params, "checkId"), requestId),
);
