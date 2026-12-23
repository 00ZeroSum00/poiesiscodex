import { z } from "zod";
import { authedRoute, readJson } from "@/server/http/api.ts";
import { promptParam } from "@/server/http/prompt-param.ts";
import { db } from "@/server/db/client.ts";
import { archivePrompt, getPrompt, updatePrompt } from "@/server/services/prompts/library.ts";
import { promptUpdateSchema } from "@/shared/schemas/prompts.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getPrompt(db, actor, promptParam(params)),
);

/** Name, description and category change in place; new text makes a new version. */
export const PATCH = authedRoute(async ({ req, actor, params }) =>
  updatePrompt(db, actor, promptParam(params), await readJson(req, promptUpdateSchema)),
);

/** Archives the prompt (its versions stay, so old runs still name them). */
export const DELETE = authedRoute(async ({ req, actor, params }) => {
  const { expectedVersion } = await readJson(
    req,
    z.object({ expectedVersion: z.number().int().min(1) }),
  );
  await archivePrompt(db, actor, promptParam(params), expectedVersion);
  return new Response(null, { status: 204 });
});
