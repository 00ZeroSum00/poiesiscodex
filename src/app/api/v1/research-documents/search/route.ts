import { db } from "@/server/db/client.ts";
import { authedRoute, readQuery } from "@/server/http/api.ts";
import { searchResearch } from "@/server/services/research/library.ts";
import { researchSearchQuerySchema } from "@/shared/schemas/research.ts";

/** Keyword search across research passages, Research snippets and Codex research notes. */
export const GET = authedRoute(async ({ req, actor }) =>
  searchResearch(db, actor, readQuery(req, researchSearchQuerySchema)),
);
