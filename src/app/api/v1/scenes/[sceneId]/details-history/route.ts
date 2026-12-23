import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { listDetailChanges } from "@/server/services/structure/detail-history.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  listDetailChanges(db, actor, idParam(params, "sceneId")),
);
