import { db } from "@/server/db/client.ts";
import { authedRoute } from "@/server/http/api.ts";
import { notFound } from "@/server/http/errors.ts";
import { assertCan } from "@/server/permissions/index.ts";

export const GET = authedRoute(async ({ actor }) => {
  assertCan(actor, "user.read", { type: "user", id: actor.userId });
  const user = await db.user.findUnique({
    where: { id: actor.userId },
    select: { id: true, name: true, email: true, role: true },
  });
  if (!user) throw notFound();
  return { user, workspace: actor.workspace };
});
