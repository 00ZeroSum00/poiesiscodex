import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { updateChapter } from "@/server/services/structure/structure.ts";
import { chapterUpdateSchema } from "@/shared/schemas/structure.ts";

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateChapter(db, actor, idParam(params, "chapterId"), await readJson(req, chapterUpdateSchema), {
    requestId,
  }),
);
