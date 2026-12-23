import { db } from "@/server/db/client.ts";
import { serverEnv } from "@/server/env.ts";
import { authedRoute } from "@/server/http/api.ts";
import { systemStatus } from "@/server/services/system/status.ts";

/** Settings → System (P16-01): the server's version, database, migrations and disk. Owner only. */
export const GET = authedRoute(async ({ actor }) =>
  systemStatus(db, actor, serverEnv().ASSET_ROOT),
);
