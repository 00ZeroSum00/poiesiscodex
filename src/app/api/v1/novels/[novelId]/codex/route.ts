import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson, readQuery } from "@/server/http/api.ts";
import { createEntry, listEntries } from "@/server/services/codex/entries.ts";
import { entryCreateSchema, entryListQuerySchema } from "@/shared/schemas/codex.ts";

export const GET = authedRoute(async ({ req, actor, params }) =>
  listEntries(db, actor, idParam(params, "novelId"), readQuery(req, entryListQuerySchema)),
);

export const POST = authedRoute(
  async ({ req, actor, params, requestId }) =>
    Response.json(
      await createEntry(
        db,
        actor,
        idParam(params, "novelId"),
        await readJson(req, entryCreateSchema),
        { requestId },
      ),
      { status: 201 },
    ),
  { idempotent: true },
);
