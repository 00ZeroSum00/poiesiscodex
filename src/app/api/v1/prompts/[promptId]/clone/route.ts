import { authedRoute, readJson } from "@/server/http/api.ts";
import { promptParam } from "@/server/http/prompt-param.ts";
import { db } from "@/server/db/client.ts";
import { clonePrompt } from "@/server/services/prompts/library.ts";
import { promptCloneSchema } from "@/shared/schemas/prompts.ts";

export const POST = authedRoute(
  async ({ req, actor, params }) =>
    Response.json(
      await clonePrompt(db, actor, promptParam(params), await readJson(req, promptCloneSchema)),
      { status: 201 },
    ),
  { idempotent: true },
);
