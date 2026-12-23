import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { refreshMentions } from "@/server/services/codex/mentions.ts";

export const POST = authedRoute(async ({ actor, params }) => {
  await refreshMentions(db, actor, idParam(params, "novelId"));
  return Response.json({ queued: true }, { status: 202 });
});
