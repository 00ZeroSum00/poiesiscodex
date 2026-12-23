import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { listImports } from "@/server/services/import/import.ts";

/** Import history (ADR-109). */
export const GET = authedRoute(async ({ actor, params }) =>
  listImports(db, actor, idParam(params, "novelId")),
);
