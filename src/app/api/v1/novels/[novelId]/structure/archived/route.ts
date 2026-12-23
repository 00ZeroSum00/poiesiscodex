import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { listArchived } from "@/server/services/structure/structure.ts";

export const GET = authedRoute(({ actor, params }) =>
  listArchived(db, actor, idParam(params, "novelId")),
);
