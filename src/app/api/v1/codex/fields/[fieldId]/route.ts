import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { deleteField, updateField } from "@/server/services/codex/fields.ts";
import { fieldDeleteSchema, fieldUpdateSchema } from "@/shared/schemas/codex.ts";

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateField(db, actor, idParam(params, "fieldId"), await readJson(req, fieldUpdateSchema), {
    requestId,
  }),
);

export const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
  await deleteField(db, actor, idParam(params, "fieldId"), await readJson(req, fieldDeleteSchema), {
    requestId,
  });
  return new Response(null, { status: 204 });
});
