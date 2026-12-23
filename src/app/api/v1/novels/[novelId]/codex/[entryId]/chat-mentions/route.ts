import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { chatMentions } from "@/server/services/chat/mentions.ts";

/** Names of this entry in your own chats about this novel (WSH-009). */
export const GET = authedRoute(async ({ actor, params }) =>
  chatMentions(db, actor, idParam(params, "entryId"), idParam(params, "novelId")),
);
