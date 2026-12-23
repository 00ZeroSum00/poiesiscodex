import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { getEntryRevision } from "@/server/services/codex/entries.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getEntryRevision(db, actor, idParam(params, "revisionId")),
);
