import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { previewCheck } from "@/server/services/checks/checks.ts";
import { checkPreviewSchema } from "@/shared/schemas/story-checks.ts";

/** What a story check would send, scene by scene (ADR-148). Reads only; sends nothing. */
export const POST = authedRoute(async ({ req, actor, params }) =>
  previewCheck(db, actor, idParam(params, "novelId"), await readJson(req, checkPreviewSchema)),
);
