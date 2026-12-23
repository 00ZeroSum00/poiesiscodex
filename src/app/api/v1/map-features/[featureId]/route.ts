import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { deleteFeature, getFeature, updateFeature } from "@/server/services/atlas/maps.ts";
import { featureUpdateSchema, versionOnlySchema } from "@/shared/schemas/atlas.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getFeature(db, actor, idParam(params, "featureId")),
);

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateFeature(db, actor, idParam(params, "featureId"), await readJson(req, featureUpdateSchema), {
    requestId,
  }),
);

export const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
  const { expectedVersion } = await readJson(req, versionOnlySchema);
  await deleteFeature(db, actor, idParam(params, "featureId"), expectedVersion, { requestId });
  return new Response(null, { status: 204 });
});
