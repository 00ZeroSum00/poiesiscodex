import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createField, listFields } from "@/server/services/codex/fields.ts";
import { fieldCreateSchema } from "@/shared/schemas/codex.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  listFields(db, actor, idParam(params, "novelId")),
);

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await createField(
        db,
        actor,
        idParam(params, "novelId"),
        await readJson(req, fieldCreateSchema),
        { requestId },
      ),
      { status: 201 },
    ),
  { idempotent: true },
);
