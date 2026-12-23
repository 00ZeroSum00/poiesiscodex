import { notFound } from "next/navigation";
import { AtlasWorkspace } from "@/features/atlas/atlas-workspace.tsx";
import { requireActor } from "@/server/auth/page-session.ts";
import { can } from "@/server/permissions/index.ts";
import { loadProject } from "@/server/services/library/project.ts";

export const metadata = { title: "Atlas" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function AtlasPage({
  params,
  searchParams,
}: {
  params: Promise<{ novelId: string }>;
  searchParams: Promise<{ map?: string; feature?: string }>;
}) {
  const actor = await requireActor();
  const { novelId } = await params;
  const { map, feature } = await searchParams;
  const novel = await loadProject(actor, novelId);
  if (!novel) notFound();
  const scope = { type: "workspace" as const, id: actor.workspace?.id ?? "" };
  return (
    <AtlasWorkspace
      // A link to another map or feature (from "On maps") opens it afresh.
      key={`${novel.id}:${map ?? ""}:${feature ?? ""}`}
      novelId={novel.id}
      canWrite={can(actor, "library.write", scope) && novel.archivedAt === null}
      initialMapId={map && UUID.test(map) ? map : null}
      initialFeatureId={feature && UUID.test(feature) ? feature : null}
    />
  );
}
