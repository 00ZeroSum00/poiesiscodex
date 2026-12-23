import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { reorderLayers } from "@/server/services/atlas/maps.ts";
import { layerOrderSchema } from "@/shared/schemas/atlas.ts";

export const PUT = authedRoute(async ({ req, actor, params, requestId }) =>
  reorderLayers(db, actor, idParam(params, "mapId"), await readJson(req, layerOrderSchema), {
    requestId,
  }),
);
