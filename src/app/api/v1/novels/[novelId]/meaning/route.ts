import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson } from "@/server/http/api.ts";
import { actOnMeaning, meaningStatus, setMeaning } from "@/server/services/meaning/settings.ts";
import { meaningActionSchema, meaningSettingsSchema } from "@/shared/schemas/meaning.ts";

/** Search by meaning for a novel (ADR-150): is it on, and how far is the index. */
export const GET = authedRoute(({ actor, params }) =>
  meaningStatus(db, actor, idParam(params, "novelId")),
);

/** Switches it on or off, or chooses the model. */
export const PUT = authedRoute(async ({ req, actor, params, requestId }) =>
  setMeaning(
    db,
    actor,
    idParam(params, "novelId"),
    await readJson(req, meaningSettingsSchema),
    requestId,
  ),
);

/** Pauses indexing, goes on, or indexes again from the start. */
export const POST = authedRoute(async ({ req, actor, params }) =>
  actOnMeaning(
    db,
    actor,
    idParam(params, "novelId"),
    (await readJson(req, meaningActionSchema)).action,
  ),
);
