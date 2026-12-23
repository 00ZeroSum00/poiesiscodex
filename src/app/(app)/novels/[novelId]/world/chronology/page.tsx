import { notFound } from "next/navigation";
import { ChronologyWorkspace } from "@/features/chronology/chronology-workspace.tsx";
import { requireActor } from "@/server/auth/page-session.ts";
import { can } from "@/server/permissions/index.ts";
import { loadProject } from "@/server/services/library/project.ts";

export const metadata = { title: "Chronology" };

export default async function ChronologyPage({ params }: { params: Promise<{ novelId: string }> }) {
  const actor = await requireActor();
  const { novelId } = await params;
  const novel = await loadProject(actor, novelId);
  if (!novel) notFound();
  const scope = { type: "workspace" as const, id: actor.workspace?.id ?? "" };
  return (
    <ChronologyWorkspace
      key={novel.id}
      novelId={novel.id}
      series={novel.series ? { id: novel.series.id, title: novel.series.title } : null}
      canWrite={can(actor, "library.write", scope) && novel.archivedAt === null}
    />
  );
}
