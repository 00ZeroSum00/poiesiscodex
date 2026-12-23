import { authedRoute, idParam } from "@/server/http/api.ts";
import { getRun } from "@/server/services/ai/runs.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getRun(actor, idParam(params, "runId")),
);
