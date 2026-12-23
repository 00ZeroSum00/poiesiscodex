import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createSnippetCheckpoint, listSnippetRevisions } from "@/server/services/codex/snippets.ts";
import { codexCheckpointSchema } from "@/shared/schemas/codex.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  listSnippetRevisions(db, actor, idParam(params, "snippetId")),
);

export const POST = authedRoute(async ({ req, actor, params, requestId }) => {
  const { label } = await readJson(req, codexCheckpointSchema);
  return Response.json(
    await createSnippetCheckpoint(db, actor, idParam(params, "snippetId"), label, { requestId }),
    { status: 201 },
  );
});
