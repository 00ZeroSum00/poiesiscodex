import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { updateScene } from "@/server/services/structure/structure.ts";
import { sceneUpdateSchema } from "@/shared/schemas/structure.ts";

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateScene(db, actor, idParam(params, "sceneId"), await readJson(req, sceneUpdateSchema), {
    requestId,
  }),
);
