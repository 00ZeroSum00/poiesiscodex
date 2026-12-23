import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { updateAct } from "@/server/services/structure/structure.ts";
import { actUpdateSchema } from "@/shared/schemas/structure.ts";

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateAct(db, actor, idParam(params, "actId"), await readJson(req, actUpdateSchema), {
    requestId,
  }),
);
