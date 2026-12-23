import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { splitSceneContent } from "@/server/services/manuscript/split.ts";
import { splitContentSchema } from "@/shared/schemas/manuscript.ts";

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    splitSceneContent(
      db,
      actor,
      idParam(params, "sceneId"),
      await readJson(req, splitContentSchema),
      {
        requestId,
      },
    ),
  { idempotent: true },
);
