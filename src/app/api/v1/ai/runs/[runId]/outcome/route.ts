import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { recordOutcome } from "@/server/services/ai/runs.ts";
import { runOutcomeSchema } from "@/shared/schemas/ai.ts";

/** Records what the author did with an editor draft (no text is stored). */
export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  recordOutcome(actor, idParam(params, "runId"), await readJson(req, runOutcomeSchema), {
    requestId,
  }),
);
