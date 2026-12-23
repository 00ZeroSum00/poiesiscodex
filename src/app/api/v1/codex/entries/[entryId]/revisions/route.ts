import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createEntryCheckpoint, listEntryRevisions } from "@/server/services/codex/entries.ts";
import { codexCheckpointSchema } from "@/shared/schemas/codex.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  listEntryRevisions(db, actor, idParam(params, "entryId")),
);

export const POST = authedRoute(async ({ req, actor, params, requestId }) => {
  const { label } = await readJson(req, codexCheckpointSchema);
  return Response.json(
    await createEntryCheckpoint(db, actor, idParam(params, "entryId"), label, { requestId }),
    { status: 201 },
  );
});
