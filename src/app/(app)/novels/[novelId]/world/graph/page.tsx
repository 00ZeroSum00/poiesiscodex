import { notFound } from "next/navigation";
import { GraphWorkspace } from "@/features/graph/graph-workspace.tsx";
import { requireActor } from "@/server/auth/page-session.ts";
import { loadProject } from "@/server/services/library/project.ts";

export const metadata = { title: "Graph" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function GraphPage({
  params,
  searchParams,
}: {
  params: Promise<{ novelId: string }>;
  searchParams: Promise<{ entry?: string }>;
}) {
  const actor = await requireActor();
  const { novelId } = await params;
  const { entry } = await searchParams;
  const novel = await loadProject(actor, novelId);
  if (!novel) notFound();
  return (
    <GraphWorkspace
      // "Show in graph" from another entry starts afresh on that entry.
      key={`${novel.id}:${entry ?? ""}`}
      novelId={novel.id}
      novelTitle={novel.title}
      initialEntryId={entry && UUID.test(entry) ? entry : null}
    />
  );
}
