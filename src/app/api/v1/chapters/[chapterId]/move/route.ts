import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { moveNode } from "@/server/services/structure/structure.ts";
import { moveSchema } from "@/shared/schemas/structure.ts";

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  moveNode(db, actor, "chapter", idParam(params, "chapterId"), await readJson(req, moveSchema), {
    requestId,
  }),
);
