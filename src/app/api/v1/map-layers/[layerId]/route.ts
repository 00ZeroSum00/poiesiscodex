import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { deleteLayer, updateLayer } from "@/server/services/atlas/maps.ts";
import { layerUpdateSchema, versionOnlySchema } from "@/shared/schemas/atlas.ts";

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateLayer(db, actor, idParam(params, "layerId"), await readJson(req, layerUpdateSchema), {
    requestId,
  }),
);

/** Its features stay on the map with no layer; answers with the map. */
export const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
  const { expectedVersion } = await readJson(req, versionOnlySchema);
  return deleteLayer(db, actor, idParam(params, "layerId"), expectedVersion, { requestId });
});
