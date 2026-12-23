import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { sendMessage } from "@/server/services/chat/threads.ts";
import { contextRunSchema } from "@/shared/schemas/context.ts";

/** Sends a message from a preview; 409 context_changed if the context differs from it. */
export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await sendMessage(actor, idParam(params, "threadId"), await readJson(req, contextRunSchema), {
        requestId,
      }),
      { status: 201 },
    ),
  { idempotent: true },
);
