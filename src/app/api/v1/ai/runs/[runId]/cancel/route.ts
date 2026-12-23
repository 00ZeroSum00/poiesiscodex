import { authedRoute, idParam } from "@/server/http/api.ts";
import { cancelRun } from "@/server/services/ai/runs.ts";

export const POST = authedRoute(async ({ actor, params, requestId }) =>
  cancelRun(actor, idParam(params, "runId"), { requestId }),
);
