import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { duplicateNode } from "@/server/services/structure/structure.ts";
import { duplicateSchema } from "@/shared/schemas/structure.ts";

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await duplicateNode(
        db,
        actor,
        "scene",
        idParam(params, "sceneId"),
        await readJson(req, duplicateSchema),
        {
          requestId,
        },
      ),
      { status: 201 },
    ),
  { idempotent: true },
);
