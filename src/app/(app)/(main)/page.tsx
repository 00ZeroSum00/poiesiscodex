import { LibraryView } from "@/features/library/library-view.tsx";
import { requireActor } from "@/server/auth/page-session.ts";
import { can } from "@/server/permissions/index.ts";
import { db } from "@/server/db/client.ts";

export const metadata = { title: "Library" };

export default async function LibraryPage() {
  const actor = await requireActor();
  const workspaceId = actor.workspace?.id ?? "";
  const scope = { type: "workspace" as const, id: workspaceId };
  const user = await db.user.findUniqueOrThrow({
    where: { id: actor.userId },
    select: { name: true },
  });
  return (
    <LibraryView
      authorName={user.name}
      canWrite={can(actor, "library.write", scope)}
      canPurge={can(actor, "library.purge", scope)}
      canManagePrompts={actor.workspace?.role === "owner"}
    />
  );
}
