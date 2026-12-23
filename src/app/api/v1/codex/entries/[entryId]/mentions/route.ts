import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { entryMentions } from "@/server/services/codex/mentions.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  entryMentions(db, actor, idParam(params, "entryId")),
);
