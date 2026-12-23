import { z } from "zod";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { archiveConnection, updateConnection } from "@/server/services/ai/connections.ts";
import { connectionUpdateSchema } from "@/shared/schemas/ai.ts";

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateConnection(
    actor,
    idParam(params, "connectionId"),
    await readJson(req, connectionUpdateSchema),
    { requestId },
  ),
);

/** Archives the connection (its runs keep their history); running generations stop. */
export const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
  const { expectedVersion } = await readJson(
    req,
    z.object({ expectedVersion: z.number().int().min(1) }),
  );
  await archiveConnection(actor, idParam(params, "connectionId"), expectedVersion, { requestId });
  return new Response(null, { status: 204 });
});
