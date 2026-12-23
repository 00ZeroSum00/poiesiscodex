import { authedRoute, idParam } from "@/server/http/api.ts";
import { refreshModels } from "@/server/services/ai/connections.ts";

/** Asks the provider which models it has and records them (discovery). */
export const POST = authedRoute(async ({ actor, params, requestId }) =>
  refreshModels(actor, idParam(params, "connectionId"), { requestId }),
);
