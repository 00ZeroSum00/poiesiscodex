import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { membershipImpact } from "@/server/services/codex/scope.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  membershipImpact(db, actor, idParam(params, "novelId")),
);
