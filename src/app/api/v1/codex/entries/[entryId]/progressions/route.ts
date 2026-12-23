import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createProgression, listProgressions } from "@/server/services/codex/progressions.ts";
import { progressionCreateSchema } from "@/shared/schemas/codex.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  listProgressions(db, actor, idParam(params, "entryId")),
);

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await createProgression(
        db,
        actor,
        idParam(params, "entryId"),
        await readJson(req, progressionCreateSchema),
        { requestId },
      ),
      { status: 201 },
    ),
  { idempotent: true },
);
