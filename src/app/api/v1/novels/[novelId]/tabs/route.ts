import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readQuery } from "@/server/http/api.ts";
import { lookUpTabs } from "@/server/services/tabs/tabs.ts";
import { tabsQuerySchema } from "@/shared/tabs.ts";

/** Titles and state of the working tabs this browser remembers (ADR-151). */
export const GET = authedRoute(({ req, actor, params }) =>
  lookUpTabs(db, actor, idParam(params, "novelId"), readQuery(req, tabsQuerySchema).items),
);
