import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createScene } from "@/server/services/structure/structure.ts";
import { sceneCreateSchema } from "@/shared/schemas/structure.ts";

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) => {
    const input = await readJson(req, sceneCreateSchema);
    return Response.json(
      await createScene(db, actor, idParam(params, "chapterId"), input, { requestId }),
      {
        status: 201,
      },
    );
  },
  { idempotent: true },
);
