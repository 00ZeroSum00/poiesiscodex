import { authedRoute, idParam } from "@/server/http/api.ts";
import { db } from "@/server/db/client.ts";
import { effectivePrompts } from "@/server/services/prompts/library.ts";

/** The prompt each type uses in this novel, and where that choice comes from. */
export const GET = authedRoute(async ({ actor, params }) =>
  effectivePrompts(db, actor, idParam(params, "novelId")),
);
