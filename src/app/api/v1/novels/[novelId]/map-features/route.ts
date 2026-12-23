import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readQuery } from "@/server/http/api.ts";
import { listFeatures } from "@/server/services/atlas/maps.ts";
import { featureListQuerySchema } from "@/shared/schemas/atlas.ts";

export const GET = authedRoute(async ({ req, actor, params }) =>
  listFeatures(db, actor, idParam(params, "novelId"), readQuery(req, featureListQuerySchema)),
);
