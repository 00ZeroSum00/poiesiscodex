import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { createChapter } from "@/server/services/structure/structure.ts";
import { chapterCreateSchema } from "@/shared/schemas/structure.ts";

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) => {
    const input = await readJson(req, chapterCreateSchema);
    return Response.json(
      await createChapter(db, actor, idParam(params, "actId"), input, { requestId }),
      {
        status: 201,
      },
    );
  },
  { idempotent: true },
);
