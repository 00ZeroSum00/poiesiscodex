import { db } from "@/server/db/client.ts";
import { authedRoute, readQuery } from "@/server/http/api.ts";
import { previewPurge } from "@/server/services/history/purge.ts";
import { purgeTargetSchema } from "@/shared/schemas/purge.ts";

export const GET = authedRoute(async ({ req, actor }) =>
  previewPurge(db, actor, readQuery(req, purgeTargetSchema)),
);
