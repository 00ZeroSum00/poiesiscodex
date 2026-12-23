import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { restoreEntryRevision } from "@/server/services/codex/entries.ts";
import { codexRestoreSchema } from "@/shared/schemas/codex.ts";

export const POST = authedRoute(async ({ req, actor, params, requestId }) => {
  const { expectedVersion } = await readJson(req, codexRestoreSchema);
  return restoreEntryRevision(db, actor, idParam(params, "revisionId"), expectedVersion, {
    requestId,
  });
});
