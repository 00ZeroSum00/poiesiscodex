import { db } from "@/server/db/client.ts";
import { authedRoute, readJson } from "@/server/http/api.ts";
import { meaningSearch } from "@/server/services/meaning/search.ts";
import { meaningSearchSchema } from "@/shared/schemas/meaning.ts";

/** Search by meaning (ADR-150). A POST because it asks the local embedding model. */
export const POST = authedRoute(async ({ req, actor }) =>
  meaningSearch(db, actor, await readJson(req, meaningSearchSchema)),
);
