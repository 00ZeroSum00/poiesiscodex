import { db } from "@/server/db/client.ts";
import { authedRoute, readJson } from "@/server/http/api.ts";
import { createTag, listTags } from "@/server/services/codex/fields.ts";
import { tagCreateSchema } from "@/shared/schemas/codex.ts";

export const GET = authedRoute(async ({ actor }) => listTags(db, actor));

export const POST = authedRoute(
  async ({ req, actor, requestId }) =>
    Response.json(await createTag(db, actor, await readJson(req, tagCreateSchema), { requestId }), {
      status: 201,
    }),
  { idempotent: true },
);
