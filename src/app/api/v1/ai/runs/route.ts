import { authedRoute, readJson } from "@/server/http/api.ts";
import { createRun, listRuns } from "@/server/services/ai/runs.ts";
import { runCreateSchema } from "@/shared/schemas/ai.ts";

/** The signed-in person's recent runs. */
export const GET = authedRoute(async ({ actor }) => listRuns(actor));

/** Queues a generation. Not idempotent on purpose: a retry is a new, explicit run. */
export const POST = authedRoute(async ({ req, actor, requestId }) =>
  Response.json(await createRun(actor, await readJson(req, runCreateSchema), { requestId }), {
    status: 201,
  }),
);
