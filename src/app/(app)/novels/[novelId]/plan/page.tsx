import { notFound } from "next/navigation";
import { PlanWorkspace } from "@/features/plan/plan-workspace.tsx";
import { requireActor } from "@/server/auth/page-session.ts";
import { can } from "@/server/permissions/index.ts";
import { loadProject } from "@/server/services/library/project.ts";

export const metadata = { title: "Plan" };

export default async function PlanPage({ params }: { params: Promise<{ novelId: string }> }) {
  const actor = await requireActor();
  const { novelId } = await params;
  const novel = await loadProject(actor, novelId);
  if (!novel) notFound();
  const canWrite = can(actor, "library.write", {
    type: "novel",
    id: novel.id,
    workspaceId: actor.workspace?.id ?? "",
  });
  return <PlanWorkspace key={novel.id} novelId={novel.id} canWrite={canWrite} />;
}
