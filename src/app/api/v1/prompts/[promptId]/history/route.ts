import { authedRoute } from "@/server/http/api.ts";
import { promptParam } from "@/server/http/prompt-param.ts";
import { db } from "@/server/db/client.ts";
import { promptHistory } from "@/server/services/prompts/library.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  promptHistory(db, actor, promptParam(params)),
);
