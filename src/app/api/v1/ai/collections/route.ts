import { authedRoute, readJson } from "@/server/http/api.ts";
import { createCollection, listCollections } from "@/server/services/ai/models.ts";
import { collectionCreateSchema } from "@/shared/schemas/ai.ts";

export const GET = authedRoute(async ({ actor }) => listCollections(actor));

export const POST = authedRoute(
  async ({ req, actor, requestId }) =>
    Response.json(
      await createCollection(actor, await readJson(req, collectionCreateSchema), { requestId }),
      { status: 201 },
    ),
  { idempotent: true },
);
