import { db } from "@/server/db/client.ts";
import { publicRoute, readJson } from "@/server/http/api.ts";
import { bootstrapOwner, isSetupComplete } from "@/server/services/setup/bootstrap.ts";
import { ownerSetupSchema } from "@/shared/schemas/setup.ts";

/** Whether the one-time owner setup has been completed. Reveals nothing else. */
export const GET = publicRoute(async () => ({ complete: await isSetupComplete(db) }));

/** Completes owner setup with a token from `pnpm owner:setup-token`. */
export const POST = publicRoute(
  async ({ req, requestId }) => {
    const input = await readJson(req, ownerSetupSchema);
    await bootstrapOwner(db, input, { requestId });
    return Response.json({ complete: true }, { status: 201 });
  },
  { maxBodyBytes: 4096 },
);
