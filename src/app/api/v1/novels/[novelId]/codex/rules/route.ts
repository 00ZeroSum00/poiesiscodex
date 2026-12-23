import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { editorMatchRules } from "@/server/services/codex/mentions.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  editorMatchRules(db, actor, idParam(params, "novelId")),
);
