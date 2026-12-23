import { notFound } from "next/navigation";
import { FamilyWorkspace } from "@/features/genealogy/family-workspace.tsx";
import { requireActor } from "@/server/auth/page-session.ts";
import { loadProject } from "@/server/services/library/project.ts";

export const metadata = { title: "Family trees" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function FamilyPage({
  params,
  searchParams,
}: {
  params: Promise<{ novelId: string }>;
  searchParams: Promise<{ person?: string }>;
}) {
  const actor = await requireActor();
  const { novelId } = await params;
  const { person } = await searchParams;
  const novel = await loadProject(actor, novelId);
  if (!novel) notFound();
  return (
    <FamilyWorkspace
      // "Show family tree" from another entry starts afresh on that person.
      key={`${novel.id}:${person ?? ""}`}
      novelId={novel.id}
      initialPersonId={person && UUID.test(person) ? person : null}
    />
  );
}
