import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { deleteLabel, updateLabel } from "@/server/services/structure/labels.ts";
import { labelDeleteSchema, labelUpdateSchema } from "@/shared/schemas/structure.ts";

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateLabel(db, actor, idParam(params, "labelId"), await readJson(req, labelUpdateSchema), {
    requestId,
  }),
);

/** Deletes the label and removes it from its scenes. */
export const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
  const { expectedVersion } = await readJson(req, labelDeleteSchema);
  await deleteLabel(db, actor, idParam(params, "labelId"), expectedVersion, { requestId });
  return new Response(null, { status: 204 });
});
