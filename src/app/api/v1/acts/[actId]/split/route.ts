import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { splitNode } from "@/server/services/structure/structure.ts";
import { splitSchema } from "@/shared/schemas/structure.ts";

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  splitNode(db, actor, "act", idParam(params, "actId"), await readJson(req, splitSchema), {
    requestId,
  }),
);
