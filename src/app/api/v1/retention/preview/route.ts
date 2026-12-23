import { db } from "@/server/db/client.ts";
import { authedRoute, readQuery } from "@/server/http/api.ts";
import { previewRetention } from "@/server/services/history/retention.ts";
import { retentionPreviewQuerySchema } from "@/shared/schemas/history.ts";

/** How many automatic revisions a rule would remove now (nothing is removed). */
export const GET = authedRoute(async ({ req, actor }) =>
  previewRetention(db, actor, readQuery(req, retentionPreviewQuerySchema).days),
);
