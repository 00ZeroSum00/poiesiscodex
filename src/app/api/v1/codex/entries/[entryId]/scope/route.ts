import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson, readQuery } from "@/server/http/api.ts";
import { changeEntryScope, entryScopeImpact } from "@/server/services/codex/scope.ts";
import { entryScopeQuerySchema, entryScopeSchema } from "@/shared/schemas/codex.ts";

/** Preview: what moving the entry would affect (LIB-009). */
export const GET = authedRoute(async ({ req, actor, params }) => {
  const query = readQuery(req, entryScopeQuerySchema);
  return entryScopeImpact(db, actor, idParam(params, "entryId"), query.to, query.novelId);
});

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  changeEntryScope(db, actor, idParam(params, "entryId"), await readJson(req, entryScopeSchema), {
    requestId,
  }),
);
