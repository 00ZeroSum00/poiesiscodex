import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { commitExtraction } from "@/server/services/extract/extract.ts";
import { extractCommitSchema } from "@/shared/schemas/extract.ts";

/** Adds the chosen extracted items in one transaction, after existing content (EXT-004). */
export const POST = authedRoute(
  async ({ req, actor, params, requestId }) => {
    const input = await readJson(req, extractCommitSchema);
    return Response.json(
      await commitExtraction(db, actor, idParam(params, "novelId"), input, { requestId }),
      { status: 201 },
    );
  },
  { idempotent: true },
);
