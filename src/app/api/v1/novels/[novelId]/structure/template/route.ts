import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { applyTemplate } from "@/server/services/structure/templates.ts";
import { templateApplySchema } from "@/shared/schemas/structure.ts";

/** Appends a template's acts, chapters and scenes after the existing ones. */
export const POST = authedRoute(
  async ({ req, actor, params, requestId }) => {
    const input = await readJson(req, templateApplySchema);
    return applyTemplate(db, actor, idParam(params, "novelId"), input.templateId, { requestId });
  },
  { idempotent: true },
);
