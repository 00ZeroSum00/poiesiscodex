import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { getNovel, purgeNovel, updateNovel } from "@/server/services/library/novels.ts";
import { novelUpdateSchema, purgeSchema } from "@/shared/schemas/library.ts";

export const GET = authedRoute(({ actor, params }) =>
  getNovel(db, actor, idParam(params, "novelId")),
);

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateNovel(db, actor, idParam(params, "novelId"), await readJson(req, novelUpdateSchema), {
    requestId,
  }),
);

/** Permanent deletion from the trash (FND-020). */
export const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
  await purgeNovel(db, actor, idParam(params, "novelId"), await readJson(req, purgeSchema), {
    requestId,
  });
  return new Response(null, { status: 204 });
});
