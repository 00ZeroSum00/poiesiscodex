import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { novelGraph } from "@/server/services/codex/graph.ts";

// GET /api/v1/novels/:novelId/graph — the relations between the Codex entries a novel can
// see, for World → Graph (P14-07, EXN-005).
export const GET = authedRoute(async ({ actor, params }) =>
  novelGraph(db, actor, idParam(params, "novelId")),
);
