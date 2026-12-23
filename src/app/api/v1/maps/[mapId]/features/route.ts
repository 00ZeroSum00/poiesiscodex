import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createFeature } from "@/server/services/atlas/maps.ts";
import { featureCreateSchema } from "@/shared/schemas/atlas.ts";

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await createFeature(
        db,
        actor,
        idParam(params, "mapId"),
        await readJson(req, featureCreateSchema),
        { requestId },
      ),
      { status: 201 },
    ),
  { idempotent: true },
);
