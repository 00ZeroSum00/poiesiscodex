import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { deleteTag, updateTag } from "@/server/services/codex/fields.ts";
import { tagDeleteSchema, tagUpdateSchema } from "@/shared/schemas/codex.ts";

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateTag(db, actor, idParam(params, "tagId"), await readJson(req, tagUpdateSchema), {
    requestId,
  }),
);

export const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
  const { expectedVersion } = await readJson(req, tagDeleteSchema);
  await deleteTag(db, actor, idParam(params, "tagId"), expectedVersion, { requestId });
  return new Response(null, { status: 204 });
});
