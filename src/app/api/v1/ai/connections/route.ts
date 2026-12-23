import { authedRoute, readJson } from "@/server/http/api.ts";
import { createConnection, listConnections } from "@/server/services/ai/connections.ts";
import { connectionCreateSchema } from "@/shared/schemas/ai.ts";

export const GET = authedRoute(async ({ actor }) => listConnections(actor));

export const POST = authedRoute(
  async ({ req, actor, requestId }) =>
    Response.json(
      await createConnection(actor, await readJson(req, connectionCreateSchema), { requestId }),
      { status: 201 },
    ),
  { idempotent: true },
);
