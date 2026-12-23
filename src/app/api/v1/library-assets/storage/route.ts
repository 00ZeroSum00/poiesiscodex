import { db } from "@/server/db/client.ts";
import { authedRoute, readJson } from "@/server/http/api.ts";
import { setStorageQuota, storageUsage } from "@/server/services/assets/library.ts";
import { storageQuotaUpdateSchema } from "@/shared/schemas/assets.ts";

/** Stored files and the workspace's storage limit (ADR-124). */
export const GET = authedRoute(async ({ actor }) => storageUsage(db, actor));

/** Owner only. Changing the limit never deletes anything. */
export const PUT = authedRoute(async ({ req, actor, requestId }) =>
  setStorageQuota(db, actor, await readJson(req, storageQuotaUpdateSchema), { requestId }),
);
