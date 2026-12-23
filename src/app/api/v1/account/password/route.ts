import { db } from "@/server/db/client.ts";
import { authedRoute, readJson } from "@/server/http/api.ts";
import { changePassword } from "@/server/services/account/password.ts";
import { passwordChangeSchema } from "@/shared/schemas/password.ts";

/** Changes the signed-in user's own password; their other browsers are signed out. */
export const POST = authedRoute(
  async ({ req, actor, requestId }) => {
    const input = await readJson(req, passwordChangeSchema);
    return changePassword(db, actor, input, { requestId });
  },
  { maxBodyBytes: 4096 },
);
