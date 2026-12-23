import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { runFromPreview } from "@/server/services/ai/context.ts";
import { contextRunSchema } from "@/shared/schemas/context.ts";

/** Starts a run from a preview; 409 context_changed if the context differs from it. */
export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await runFromPreview(
        actor,
        idParam(params, "novelId"),
        await readJson(req, contextRunSchema),
        {
          requestId,
        },
      ),
      { status: 201 },
    ),
  { idempotent: true },
);
