import { authedRoute, idParam } from "@/server/http/api.ts";
import { selectReply } from "@/server/services/chat/threads.ts";

/** Makes this answer the one later messages build on. */
export const POST = authedRoute(async ({ actor, params, requestId }) =>
  selectReply(actor, idParam(params, "messageId"), { requestId }),
);
