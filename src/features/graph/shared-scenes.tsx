"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Dialog } from "@/components/ui/dialog.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { splitExcerpt } from "@/shared/codex/mentions.ts";
import { sceneCount, type TogetherScenesDto } from "@/shared/graph/graph.ts";

// The scenes two entries share (P17-06, EXN-015, ADR-139), opened from an appear-together line
// or from the list view. Read when opened; nothing here is stored or becomes a relation.

type How = TogetherScenesDto["scenes"][number]["how"]["a"];

const HOW: Record<How[number], string> = {
  mention: "named in the text",
  reference: "linked to the scene",
  pov: "point of view",
};

export function SharedScenes({
  novelId,
  pair,
  names,
  onClose,
}: {
  novelId: string;
  pair: { a: string; b: string };
  names: { a: string; b: string };
  onClose: () => void;
}) {
  const [data, setData] = useState<TogetherScenesDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    apiFetch<TogetherScenesDto>(`/novels/${novelId}/graph/together?a=${pair.a}&b=${pair.b}`)
      .then((next) => {
        if (live) setData(next);
      })
      .catch((failure: unknown) => {
        if (live) setError(errorMessage(failure, "The shared scenes could not be loaded."));
      });
    return () => {
      live = false;
    };
  }, [novelId, pair.a, pair.b]);

  return (
    <Dialog
      open
      wide
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`${names.a} and ${names.b}`}
      description={
        data ? `They appear together in ${sceneCount(data.scenes.length)}.` : "Scenes they share."
      }
    >
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : !data ? (
        <p className="text-ink-muted">Loading…</p>
      ) : (
        <ol aria-label="Shared scenes" className="flex flex-col gap-4">
          {data.scenes.map((scene) => (
            <li key={scene.sceneId} className="flex flex-col gap-1.5">
              <h3 className="font-medium">
                <Link
                  className="hover:underline"
                  href={`/novels/${novelId}/write?scene=${scene.sceneId}`}
                >
                  {scene.place.act.label} · {scene.place.chapter.label} · {scene.place.scene.label}
                </Link>
              </h3>
              <p className="text-xs text-ink-muted">
                {data.a.name}: {scene.how.a.map((h) => HOW[h]).join(", ")}. {data.b.name}:{" "}
                {scene.how.b.map((h) => HOW[h]).join(", ")}.
              </p>
              {scene.excerpts.length > 0 ? (
                <ul className="flex flex-col gap-1">
                  {scene.excerpts.map((item, i) => {
                    const part = splitExcerpt(item.excerpt);
                    return (
                      <li key={i} className="border-l-2 border-rule pl-2 font-serif">
                        {part.before}
                        <mark className="rounded-sm bg-accent-wash px-0.5 text-ink">
                          {part.match}
                        </mark>
                        {part.after}
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}
