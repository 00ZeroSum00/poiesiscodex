import { db } from "@/server/db/client.ts";
import { publicRoute, readJson } from "@/server/http/api.ts";
import { resetOwnerPassword } from "@/server/services/account/password.ts";
import { passwordResetSchema } from "@/shared/schemas/password.ts";

/** Sets a new owner password with the one-time token from `pnpm prod:reset-password`. */
export const POST = publicRoute(
  async ({ req, requestId }) => {
    await resetOwnerPassword(db, await readJson(req, passwordResetSchema), { requestId });
    return { complete: true };
  },
  { maxBodyBytes: 4096 },
);
