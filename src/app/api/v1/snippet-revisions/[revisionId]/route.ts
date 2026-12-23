import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { getSnippetRevision } from "@/server/services/codex/snippets.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getSnippetRevision(db, actor, idParam(params, "revisionId")),
);
