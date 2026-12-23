"use client";

import type { Editor } from "@tiptap/core";
import { ChevronDown, ChevronUp } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { cn } from "@/components/ui/cn.ts";
import { highlightRuns } from "@/features/write/highlights.ts";
import type { SceneDto } from "@/shared/schemas/structure.ts";

// Write timeline (MAN-013, ADR-075): one bar per scene in view, its height following the
// scene's words, with a marker per highlight. Bars are buttons that go to the scene; the
// arrows move to the previous or next highlight across the scenes in view.

export function WriteTimeline({
  scenes,
  words,
  highlights,
  activeSceneId,
  crowded,
  sceneLabel,
  editorFor,
  onGo,
}: {
  scenes: SceneDto[];
  words: (scene: SceneDto) => number;
  highlights: Map<string, (string | null)[]>;
  activeSceneId: string | null;
  crowded: boolean;
  sceneLabel: (scene: SceneDto) => string;
  editorFor: (sceneId: string) => Editor | undefined;
  onGo: (scene: SceneDto) => void;
}) {
  if (scenes.length < 2 && (highlights.get(scenes[0]?.id ?? "")?.length ?? 0) === 0) return null;
  const total =
    highlights.size === 0 ? 0 : scenes.reduce((n, s) => n + (highlights.get(s.id)?.length ?? 0), 0);

  // Every highlight in view, in reading order.
  const move = (delta: 1 | -1) => {
    const order: { scene: SceneDto; editor: Editor; from: number; to: number }[] = [];
    for (const scene of scenes) {
      const editor = editorFor(scene.id);
      if (!editor || editor.isDestroyed) continue;
      for (const run of highlightRuns(editor.state.doc)) order.push({ scene, editor, ...run });
    }
    if (order.length === 0) return;
    const activeIndex = scenes.findIndex((scene) => scene.id === activeSceneId);
    const activeEditor = activeSceneId ? editorFor(activeSceneId) : undefined;
    const cursor = activeEditor?.state.selection.from ?? -1;
    const position = (item: (typeof order)[number]) => {
      const sceneIndex = scenes.findIndex((scene) => scene.id === item.scene.id);
      return sceneIndex < activeIndex
        ? -1
        : sceneIndex > activeIndex
          ? 1
          : Math.sign(item.from - cursor);
    };
    const target =
      delta === 1
        ? (order.find((item) => position(item) > 0) ?? order[0])
        : ([...order].reverse().find((item) => position(item) < 0) ?? order[order.length - 1]);
    if (!target) return;
    target.editor
      .chain()
      .focus()
      .setTextSelection({ from: target.from, to: target.to })
      .scrollIntoView()
      .run();
  };

  return (
    <nav
      aria-label="Timeline"
      className={cn(
        "hidden w-14 shrink-0 flex-col items-center gap-1 border-l border-rule bg-surface py-2",
        crowded ? "2xl:flex" : "lg:flex",
      )}
    >
      <IconButton
        label="Previous highlight"
        icon={<ChevronUp size={16} aria-hidden />}
        disabled={total === 0}
        onClick={() => {
          move(-1);
        }}
      />
      <span
        className="text-label text-ink-muted"
        aria-label={`${String(total)} highlights in view`}
      >
        {total}
      </span>
      <ol className="flex min-h-0 w-full flex-1 flex-col gap-0.5 px-2">
        {scenes.map((scene) => {
          const count = words(scene);
          const marks = highlights.get(scene.id) ?? [];
          return (
            <li
              key={scene.id}
              className="flex min-h-2"
              style={{ flexGrow: Math.max(1, count) + 40 }}
            >
              <button
                type="button"
                aria-label={`${sceneLabel(scene)}: ${count.toLocaleString()} words${marks.length ? `, ${String(marks.length)} highlights` : ""}`}
                aria-current={scene.id === activeSceneId ? "location" : undefined}
                title={sceneLabel(scene)}
                onClick={() => {
                  onGo(scene);
                }}
                className={cn(
                  "relative flex w-full flex-col items-end justify-center gap-0.5 rounded-sm bg-sunken pr-0.5 hover:bg-accent-wash",
                  scene.id === activeSceneId && "bg-accent-wash ring-1 ring-accent",
                )}
              >
                {marks.slice(0, 8).map((color, i) => (
                  <span
                    key={i}
                    aria-hidden
                    className="size-1.5 rounded-full"
                    style={{ background: `var(--label-${color ?? "ochre"})` }}
                  />
                ))}
              </button>
            </li>
          );
        })}
      </ol>
      <IconButton
        label="Next highlight"
        icon={<ChevronDown size={16} aria-hidden />}
        disabled={total === 0}
        onClick={() => {
          move(1);
        }}
      />
    </nav>
  );
}
