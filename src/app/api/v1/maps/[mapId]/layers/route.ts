import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createLayer } from "@/server/services/atlas/maps.ts";
import { layerCreateSchema } from "@/shared/schemas/atlas.ts";

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await createLayer(
        db,
        actor,
        idParam(params, "mapId"),
        await readJson(req, layerCreateSchema),
        {
          requestId,
        },
      ),
      { status: 201 },
    ),
  { idempotent: true },
);
