import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { getMap } from "@/server/services/atlas/maps.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getMap(db, actor, idParam(params, "mapId")),
);
