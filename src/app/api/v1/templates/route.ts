import { db } from "@/server/db/client.ts";
import { authedRoute, readJson } from "@/server/http/api.ts";
import { createTemplate, listTemplates } from "@/server/services/structure/templates.ts";
import { templateCreateSchema } from "@/shared/schemas/structure.ts";

export const GET = authedRoute(({ actor }) => listTemplates(db, actor));

export const POST = authedRoute(
  async ({ req, actor, requestId }) => {
    const input = await readJson(req, templateCreateSchema);
    return Response.json(await createTemplate(db, actor, input, { requestId }), { status: 201 });
  },
  { idempotent: true },
);
