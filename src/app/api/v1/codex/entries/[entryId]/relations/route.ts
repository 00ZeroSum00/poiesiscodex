import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createRelation, listRelations } from "@/server/services/codex/relations.ts";
import { relationCreateSchema } from "@/shared/schemas/codex.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  listRelations(db, actor, idParam(params, "entryId")),
);

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await createRelation(
        db,
        actor,
        idParam(params, "entryId"),
        await readJson(req, relationCreateSchema),
        { requestId },
      ),
      { status: 201 },
    ),
  { idempotent: true },
);
