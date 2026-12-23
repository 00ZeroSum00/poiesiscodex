import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { previewExtraction } from "@/server/services/extract/extract.ts";
import { extractPreviewSchema } from "@/shared/schemas/extract.ts";

/** Staged extraction preview (EXT-001, EXT-003): parses only; nothing is saved. */
export const POST = authedRoute(async ({ req, actor, params }) => {
  const input = await readJson(req, extractPreviewSchema);
  return previewExtraction(db, actor, idParam(params, "novelId"), input);
});
