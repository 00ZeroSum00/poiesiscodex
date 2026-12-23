import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { changeSnippetLifecycle } from "@/server/services/codex/snippets.ts";
import { snippetLifecycleSchema } from "@/shared/schemas/codex.ts";

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  changeSnippetLifecycle(
    db,
    actor,
    idParam(params, "snippetId"),
    await readJson(req, snippetLifecycleSchema),
    { requestId },
  ),
);
