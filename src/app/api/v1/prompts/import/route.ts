import { authedRoute, readJson } from "@/server/http/api.ts";
import { db } from "@/server/db/client.ts";
import { importPrompt } from "@/server/services/prompts/library.ts";
import { promptImportSchema } from "@/shared/schemas/prompts.ts";

export const POST = authedRoute(
  async ({ req, actor }) => {
    const { scope, file } = await readJson(req, promptImportSchema);
    return Response.json(await importPrompt(db, actor, scope, file), { status: 201 });
  },
  { idempotent: true },
);
