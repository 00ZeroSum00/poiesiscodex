import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson, readQuery } from "@/server/http/api.ts";
import { createSnippet, listSnippets } from "@/server/services/codex/snippets.ts";
import { snippetCreateSchema, snippetListQuerySchema } from "@/shared/schemas/codex.ts";

export const GET = authedRoute(async ({ req, actor, params }) =>
  listSnippets(db, actor, idParam(params, "novelId"), readQuery(req, snippetListQuerySchema)),
);

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await createSnippet(
        db,
        actor,
        idParam(params, "novelId"),
        await readJson(req, snippetCreateSchema),
        { requestId },
      ),
      { status: 201 },
    ),
  { idempotent: true },
);
