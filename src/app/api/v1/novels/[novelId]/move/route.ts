import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { moveNovel } from "@/server/services/library/novels.ts";
import { libraryMoveSchema } from "@/shared/schemas/library.ts";

/** Manual library order. */
export const POST = authedRoute(async ({ req, actor, params, requestId }) =>
  moveNovel(db, actor, idParam(params, "novelId"), await readJson(req, libraryMoveSchema), {
    requestId,
  }),
);
