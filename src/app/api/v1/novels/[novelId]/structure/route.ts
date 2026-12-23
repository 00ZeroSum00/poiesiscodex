import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { getStructure } from "@/server/services/structure/structure.ts";

/** The novel's active acts, chapters, scenes and labels in story order. */
export const GET = authedRoute(({ actor, params }) =>
  getStructure(db, actor, idParam(params, "novelId")),
);
