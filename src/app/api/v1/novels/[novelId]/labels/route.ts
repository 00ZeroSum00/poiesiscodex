import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createLabel } from "@/server/services/structure/labels.ts";
import { labelCreateSchema } from "@/shared/schemas/structure.ts";

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) => {
    const input = await readJson(req, labelCreateSchema);
    return Response.json(
      await createLabel(db, actor, idParam(params, "novelId"), input, { requestId }),
      {
        status: 201,
      },
    );
  },
  { idempotent: true },
);
