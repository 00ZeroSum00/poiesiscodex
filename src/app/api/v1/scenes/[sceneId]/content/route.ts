import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { getContent, saveContent } from "@/server/services/manuscript/content.ts";
import { saveContentSchema } from "@/shared/schemas/manuscript.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getContent(db, actor, idParam(params, "sceneId")),
);

export const PUT = authedRoute(async ({ req, actor, params, requestId }) =>
  saveContent(db, actor, idParam(params, "sceneId"), await readJson(req, saveContentSchema), {
    requestId,
  }),
);
