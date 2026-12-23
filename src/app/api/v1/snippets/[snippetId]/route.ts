import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { getSnippet, updateSnippet } from "@/server/services/codex/snippets.ts";
import { snippetUpdateSchema } from "@/shared/schemas/codex.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getSnippet(db, actor, idParam(params, "snippetId")),
);

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateSnippet(db, actor, idParam(params, "snippetId"), await readJson(req, snippetUpdateSchema), {
    requestId,
  }),
);
