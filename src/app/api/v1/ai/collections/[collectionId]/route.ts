import { z } from "zod";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { deleteCollection, updateCollection } from "@/server/services/ai/models.ts";
import { collectionUpdateSchema } from "@/shared/schemas/ai.ts";

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateCollection(
    actor,
    idParam(params, "collectionId"),
    await readJson(req, collectionUpdateSchema),
    { requestId },
  ),
);

/** Removes the list only; the models stay. */
export const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
  const { expectedVersion } = await readJson(
    req,
    z.object({ expectedVersion: z.number().int().min(1) }),
  );
  await deleteCollection(actor, idParam(params, "collectionId"), expectedVersion, { requestId });
  return new Response(null, { status: 204 });
});
