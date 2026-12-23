import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createFromOutline } from "@/server/services/structure/templates.ts";
import { outlineCreateSchema } from "@/shared/schemas/structure.ts";

/** Create from Outline (PLN-017, ADR-076): appends the parsed acts, chapters and scenes. */
export const POST = authedRoute(
  async ({ req, actor, params, requestId }) => {
    const input = await readJson(req, outlineCreateSchema);
    return createFromOutline(db, actor, idParam(params, "novelId"), input.text, { requestId });
  },
  { idempotent: true },
);
