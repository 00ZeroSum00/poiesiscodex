import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { commitImport } from "@/server/services/import/import.ts";
import { importCommitSchema } from "@/shared/schemas/import.ts";

/** Appends the mapped import in one transaction; never replaces (IO-005…007). */
export const POST = authedRoute(
  async ({ req, actor, params, requestId }) => {
    const input = await readJson(req, importCommitSchema);
    return Response.json(
      await commitImport(db, actor, idParam(params, "novelId"), input, { requestId }),
      { status: 201 },
    );
  },
  { idempotent: true },
);
