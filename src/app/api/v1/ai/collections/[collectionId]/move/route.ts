import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { moveCollection } from "@/server/services/ai/models.ts";
import { collectionMoveSchema } from "@/shared/schemas/ai.ts";

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  moveCollection(
    actor,
    idParam(params, "collectionId"),
    await readJson(req, collectionMoveSchema),
    {
      requestId,
    },
  ),
);
