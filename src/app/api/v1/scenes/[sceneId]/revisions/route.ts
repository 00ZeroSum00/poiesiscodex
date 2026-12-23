import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson, readQuery } from "@/server/http/api.ts";
import { createCheckpoint, listRevisions } from "@/server/services/manuscript/revisions.ts";
import { checkpointSchema, revisionListQuerySchema } from "@/shared/schemas/manuscript.ts";

export const GET = authedRoute(async ({ req, actor, params }) =>
  listRevisions(db, actor, idParam(params, "sceneId"), readQuery(req, revisionListQuerySchema)),
);

export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  Response.json(
    await createCheckpoint(
      db,
      actor,
      idParam(params, "sceneId"),
      await readJson(req, checkpointSchema),
      {
        requestId,
      },
    ),
    { status: 201 },
  ),
);
