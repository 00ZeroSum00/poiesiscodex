import { PromptLibrary } from "@/features/prompts/prompt-library.tsx";
import { requireActor } from "@/server/auth/page-session.ts";

export const metadata = { title: "Prompts" };

export default async function PromptsPage() {
  const actor = await requireActor();
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <h1 className="mb-2 text-title font-semibold">Prompts</h1>
      <p className="mb-6 max-w-2xl text-ink-muted">
        The instructions sent to AI models for each task. Nothing here contacts a model; previews
        and runs happen in a novel’s Workshop.
      </p>
      <PromptLibrary canManage={actor.workspace?.role === "owner"} />
    </div>
  );
}
