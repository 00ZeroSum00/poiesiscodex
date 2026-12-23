import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { deleteRelation, updateRelation } from "@/server/services/codex/relations.ts";
import { relationDeleteSchema, relationUpdateSchema } from "@/shared/schemas/codex.ts";

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateRelation(
    db,
    actor,
    idParam(params, "relationId"),
    await readJson(req, relationUpdateSchema),
    { requestId },
  ),
);

export const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
  const { expectedVersion } = await readJson(req, relationDeleteSchema);
  await deleteRelation(db, actor, idParam(params, "relationId"), expectedVersion, { requestId });
  return new Response(null, { status: 204 });
});
