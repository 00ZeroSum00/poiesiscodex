import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { changeLifecycle } from "@/server/services/structure/structure.ts";
import { structureLifecycleSchema } from "@/shared/schemas/structure.ts";

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  changeLifecycle(
    db,
    actor,
    "chapter",
    idParam(params, "chapterId"),
    await readJson(req, structureLifecycleSchema),
    { requestId },
  ),
);
