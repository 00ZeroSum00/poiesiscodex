import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { saveSnippetBody } from "@/server/services/codex/snippets.ts";
import { saveContentSchema } from "@/shared/schemas/manuscript.ts";

export const PUT = authedRoute(async ({ req, actor, params, requestId }) =>
  saveSnippetBody(db, actor, idParam(params, "snippetId"), await readJson(req, saveContentSchema), {
    requestId,
  }),
);
