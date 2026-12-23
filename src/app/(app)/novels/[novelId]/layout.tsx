import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { ProjectShell } from "@/features/project/project-shell.tsx";
import { requireActor } from "@/server/auth/page-session.ts";
import { db } from "@/server/db/client.ts";
import { listNovelChoices } from "@/server/services/library/novels.ts";
import { loadProject } from "@/server/services/library/project.ts";

export default async function ProjectLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ novelId: string }>;
}) {
  const actor = await requireActor();
  const { novelId } = await params;
  const novel = await loadProject(actor, novelId);
  if (!novel) notFound();
  const [user, projects] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: actor.userId }, select: { name: true, email: true } }),
    listNovelChoices(db, actor),
  ]);
  return (
    <ProjectShell
      novel={{
        id: novel.id,
        title: novel.title,
        cover: novel.cover,
        archived: novel.archivedAt !== null,
        series: novel.series ? { id: novel.series.id, title: novel.series.title } : null,
        seriesLine: novel.series
          ? `${novel.series.title} · Book ${String(novel.series.position)}`
          : null,
      }}
      projects={projects}
      user={user}
      userId={actor.userId}
      inSeries={novel.series !== null}
    >
      {children}
    </ProjectShell>
  );
}
