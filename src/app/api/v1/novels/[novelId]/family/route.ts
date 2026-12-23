import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { novelFamily } from "@/server/services/codex/family-tree.ts";

// GET /api/v1/novels/:novelId/family — family links and life years for World → Family trees
// (P14-08, EXN-006).
export const GET = authedRoute(async ({ actor, params }) =>
  novelFamily(db, actor, idParam(params, "novelId")),
);
