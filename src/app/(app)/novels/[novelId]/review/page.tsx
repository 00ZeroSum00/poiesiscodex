import { notFound } from "next/navigation";
import { ReviewWorkspace } from "@/features/review/review-workspace.tsx";
import { requireActor } from "@/server/auth/page-session.ts";
import { loadProject } from "@/server/services/library/project.ts";

export const metadata = { title: "Review" };

export default async function ReviewPage({ params }: { params: Promise<{ novelId: string }> }) {
  const actor = await requireActor();
  const { novelId } = await params;
  const novel = await loadProject(actor, novelId);
  if (!novel) notFound();
  return <ReviewWorkspace key={novel.id} novelId={novel.id} novelTitle={novel.title} />;
}
