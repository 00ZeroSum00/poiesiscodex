import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createThread, listThreads } from "@/server/services/chat/threads.ts";
import { threadCreateSchema } from "@/shared/schemas/chat.ts";

/** The author's Workshop conversations for this novel (`?archived=1` includes archived). */
export const GET = authedRoute(async ({ req, actor, params }) =>
  listThreads(actor, idParam(params, "novelId"), {
    archived: new URL(req.url).searchParams.get("archived") === "1",
  }),
);

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await createThread(
        actor,
        idParam(params, "novelId"),
        await readJson(req, threadCreateSchema),
        {
          requestId,
        },
      ),
      { status: 201 },
    ),
  { idempotent: true },
);
