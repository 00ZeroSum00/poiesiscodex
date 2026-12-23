import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { getEntry, updateEntry } from "@/server/services/codex/entries.ts";
import { entryUpdateSchema } from "@/shared/schemas/codex.ts";

export const GET = authedRoute(async ({ actor, params }) =>
  getEntry(db, actor, idParam(params, "entryId")),
);

export const PATCH = authedRoute(async ({ req, actor, params, requestId }) =>
  updateEntry(db, actor, idParam(params, "entryId"), await readJson(req, entryUpdateSchema), {
    requestId,
  }),
);
