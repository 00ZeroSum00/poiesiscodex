import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createAct } from "@/server/services/structure/structure.ts";
import { actCreateSchema } from "@/shared/schemas/structure.ts";

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) => {
    const input = await readJson(req, actCreateSchema);
    return Response.json(
      await createAct(db, actor, idParam(params, "novelId"), input, { requestId }),
      {
        status: 201,
      },
    );
  },
  { idempotent: true },
);
