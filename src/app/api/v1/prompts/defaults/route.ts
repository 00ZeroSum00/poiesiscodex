import { authedRoute, readJson } from "@/server/http/api.ts";
import { db } from "@/server/db/client.ts";
import { listDefaults, setDefault } from "@/server/services/prompts/library.ts";
import { promptDefaultSchema } from "@/shared/schemas/prompts.ts";

export const GET = authedRoute(async ({ actor }) => listDefaults(db, actor));

/** Sets (or with promptId null, removes) the default for a type at one scope. */
export const PUT = authedRoute(async ({ req, actor }) =>
  setDefault(db, actor, await readJson(req, promptDefaultSchema)),
);
