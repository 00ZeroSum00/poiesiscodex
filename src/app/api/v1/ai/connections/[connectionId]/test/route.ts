import { authedRoute, idParam } from "@/server/http/api.ts";
import { testConnection } from "@/server/services/ai/connections.ts";

/** Checks the connection; failures come back as a category and message, not an error. */
export const POST = authedRoute(async ({ actor, params, requestId }) =>
  testConnection(actor, idParam(params, "connectionId"), { requestId }),
);
