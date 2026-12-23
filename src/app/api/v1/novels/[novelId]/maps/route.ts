import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readQuery } from "@/server/http/api.ts";
import { listMaps } from "@/server/services/atlas/maps.ts";
import { mapListQuerySchema } from "@/shared/schemas/atlas.ts";

export const GET = authedRoute(async ({ req, actor, params }) =>
  listMaps(db, actor, idParam(params, "novelId"), readQuery(req, mapListQuerySchema)),
);
