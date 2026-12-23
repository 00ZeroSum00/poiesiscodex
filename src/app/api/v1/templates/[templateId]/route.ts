import { db } from "@/server/db/client.ts";
import { authedRoute, idParam } from "@/server/http/api.ts";
import { deleteTemplate } from "@/server/services/structure/templates.ts";

export const DELETE = authedRoute(async ({ actor, params, requestId }) => {
  await deleteTemplate(db, actor, idParam(params, "templateId"), { requestId });
  return new Response(null, { status: 204 });
});
