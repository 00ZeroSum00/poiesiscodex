import { z } from "zod";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { deleteThread, getThread, updateThread } from "@/server/services/chat/threads.ts";
import { threadUpdateSchema } from "@/shared/schemas/chat.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getThread(actor, idParam(params, "threadId")),
);

/** Rename, pin, archive or restore. */
export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateThread(actor, idParam(params, "threadId"), await readJson(req, threadUpdateSchema), {
    requestId,
  }),
);

/** Deletes the conversation for good (the author confirms first). */
export const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
  const { expectedVersion } = await readJson(
    req,
    z.object({ expectedVersion: z.number().int().min(1) }),
  );
  await deleteThread(actor, idParam(params, "threadId"), expectedVersion, { requestId });
  return new Response(null, { status: 204 });
});
