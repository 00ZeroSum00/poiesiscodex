"use client";

import {
  BookMarked,
  Bot,
  ChevronDown,
  ChevronRight,
  Eye,
  GripVertical,
  Plus,
  SlidersHorizontal,
  User,
} from "lucide-react";
import { useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/components/ui/cn.ts";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "@/components/ui/menu.tsx";
import { useLayout } from "@/features/theme/theme-provider.tsx";
import {
  DropLine,
  LABEL_SWATCH,
  NodeMenu,
  usePlan,
  useDropParent,
  useSortable,
} from "@/features/plan/plan-shared.tsx";
import { actName, chapterName, sceneName } from "@/features/plan/structure-ops.ts";
import {
  SCENE_STATUS_LABEL,
  type ActDto,
  type ChapterDto,
  type SceneDto,
  type StructureDto,
} from "@/shared/schemas/structure.ts";

// Grid and Outline (PLN-006, PLN-007): two layouts of the same structure document.

function DragHandle({
  handleRef,
  name,
  show,
}: {
  handleRef: React.RefObject<HTMLSpanElement | null>;
  name: string;
  show: boolean;
}) {
  // Pointer-only affordance; keyboard users have Move up/down and Move to… in the menu.
  return (
    <span
      ref={handleRef}
      aria-hidden
      title={show ? `Drag to move ${name}` : undefined}
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded text-ink-muted",
        show ? "cursor-grab hover:bg-sunken active:cursor-grabbing" : "hidden",
      )}
    >
      <GripVertical size={14} />
    </span>
  );
}

function CollapseButton({ id, name, controls }: { id: string; name: string; controls: string }) {
  const { collapsed, toggleCollapsed } = usePlan();
  const isCollapsed = collapsed.has(id);
  return (
    <IconButton
      label={isCollapsed ? `Expand ${name}` : `Collapse ${name}`}
      aria-expanded={!isCollapsed}
      aria-controls={controls}
      tooltip={false}
      icon={
        isCollapsed ? <ChevronRight size={16} aria-hidden /> : <ChevronDown size={16} aria-hidden />
      }
      onClick={() => {
        toggleCollapsed(id);
      }}
    />
  );
}

function SceneMeta({ scene }: { scene: SceneDto }) {
  const { structure, matrix, showMentions } = usePlan();
  const povName = scene.povEntryId
    ? (matrix?.entries.find((entry) => entry.id === scene.povEntryId)?.name ?? null)
    : null;
  const detected = showMentions
    ? (matrix?.cells.filter((cell) => cell.sceneId === scene.id && cell.mentions > 0).length ?? 0)
    : 0;
  const labels = scene.labelIds
    .map((id) => structure.labels.find((label) => label.id === id))
    .filter((label) => label !== undefined);
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
      <span className="rounded-full border border-rule px-1.5 py-px">
        {SCENE_STATUS_LABEL[scene.status]}
      </span>
      <span className="tabular-nums" data-testid="scene-words">
        {scene.wordCount.toLocaleString()} {scene.wordCount === 1 ? "word" : "words"}
      </span>
      {povName || scene.povCharacter ? (
        <span className="inline-flex items-center gap-1" data-testid="scene-pov">
          <User size={12} aria-hidden />
          <span className="sr-only">Point of view: </span>
          {povName ?? scene.povCharacter}
        </span>
      ) : null}
      {detected > 0 ? (
        <span className="inline-flex items-center gap-1" data-testid="scene-detected">
          <Eye size={12} aria-hidden />
          {detected} Codex {detected === 1 ? "entry" : "entries"} detected
        </span>
      ) : null}
      {scene.referenceIds.length > 0 ? (
        <span className="inline-flex items-center gap-1">
          <BookMarked size={12} aria-hidden />
          {scene.referenceIds.length} Codex {scene.referenceIds.length === 1 ? "link" : "links"}
        </span>
      ) : null}
      {scene.aiExcluded ? (
        <span className="inline-flex items-center gap-1">
          <Bot size={12} aria-hidden />
          Not sent to AI
        </span>
      ) : null}
      {labels.length > 0 ? (
        <ul aria-label="Labels" className="flex flex-wrap gap-1">
          {labels.map((label) => (
            <li
              key={label.id}
              className="inline-flex items-center gap-1 rounded-full bg-sunken px-1.5 py-px text-ink"
            >
              <span
                aria-hidden
                className="size-2 rounded-full"
                style={{ background: LABEL_SWATCH[label.color] }}
              />
              {label.name}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function SceneItem({
  scene,
  chapter,
  index,
  layout,
}: {
  scene: SceneDto;
  chapter: ChapterDto;
  index: number;
  layout: "card" | "row";
}) {
  const { canReorder, canWrite, showSummaries, cardSize, openDialog, store } = usePlan();
  const ref = useRef<HTMLLIElement>(null);
  const handleRef = useRef<HTMLSpanElement>(null);
  const name = sceneName(scene);
  const { dragging, edge } = useSortable(ref, handleRef, "scene", scene.id, "y", canReorder);
  return (
    <li
      ref={ref}
      data-testid="scene"
      className={cn(
        "group relative",
        layout === "card"
          ? "rounded-[var(--radius-control)] border border-rule bg-paper p-2"
          : "border-b border-rule py-2 last:border-b-0",
        dragging && "opacity-40",
      )}
    >
      <DropLine edge={edge} axis="y" />
      <div className="flex items-start gap-1">
        <DragHandle handleRef={handleRef} name={name} show={canReorder} />
        <div className="min-w-0 flex-1">
          <h4 className="font-medium">
            <button
              type="button"
              className={cn("text-left hover:underline", !scene.title && "text-ink-muted italic")}
              onClick={() => {
                openDialog({ type: "details", kind: "scene", id: scene.id });
              }}
            >
              {name}
            </button>
          </h4>
          {scene.subtitle ? <p className="text-xs text-ink-muted">{scene.subtitle}</p> : null}
          {showSummaries && scene.summary ? (
            <p
              className={cn(
                "mt-1 whitespace-pre-line text-ink-muted",
                layout === "card" && cardSize === "compact" && "line-clamp-2",
                layout === "card" && cardSize === "normal" && "line-clamp-4",
              )}
            >
              {scene.summary}
            </p>
          ) : null}
          <div className="mt-1.5">
            <SceneMeta scene={scene} />
          </div>
        </div>
        <NodeMenu
          kind="scene"
          node={scene}
          name={name}
          parentId={chapter.id}
          splitTarget={index > 0 ? { kind: "chapter", parent: chapter } : undefined}
        />
      </div>
      {layout === "row" && canWrite ? (
        <div className="absolute -bottom-3 left-8 z-10 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <IconButton
            label={`Insert a scene after ${name}`}
            tooltip={false}
            className="size-6 rounded-full border border-rule bg-paper"
            icon={<Plus size={12} aria-hidden />}
            onClick={() => {
              void store.createScene(chapter.id, scene.id);
            }}
          />
        </div>
      ) : null}
    </li>
  );
}

function AddButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      className="justify-start text-ink-muted"
      icon={<Plus size={14} aria-hidden />}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function ChapterBlock({
  chapter,
  act,
  index,
  layout,
}: {
  chapter: ChapterDto;
  act: ActDto;
  index: number;
  layout: "grid" | "outline";
}) {
  const {
    canReorder,
    canWrite,
    collapsed,
    numbers,
    showSummaries,
    arrangement,
    cardSize,
    openDialog,
    store,
  } = usePlan();
  const ref = useRef<HTMLLIElement>(null);
  const handleRef = useRef<HTMLSpanElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const name = chapterName(chapter, numbers.chapters);
  const rows = layout === "grid" && arrangement === "rows";
  const axis = layout === "grid" && !rows ? "x" : "y";
  const { dragging, edge } = useSortable(ref, handleRef, "chapter", chapter.id, axis, canReorder);
  const over = useDropParent(bodyRef, "scene", chapter.id, canReorder);
  const isCollapsed = collapsed.has(chapter.id);
  const bodyId = `chapter-body-${chapter.id}`;
  const sceneCount = chapter.scenes.length;
  return (
    <li
      ref={ref}
      data-testid="chapter"
      aria-label={name}
      className={cn(
        "relative flex flex-col",
        layout === "grid" ? "rounded-[var(--radius-panel)] border border-rule bg-surface" : "",
        dragging && "opacity-40",
      )}
    >
      <DropLine edge={edge} axis={axis} />
      <div
        className={cn(
          "flex items-start gap-1",
          layout === "grid" ? "border-b border-rule p-2" : "py-1",
        )}
      >
        <DragHandle handleRef={handleRef} name={name} show={canReorder} />
        <CollapseButton id={chapter.id} name={name} controls={bodyId} />
        <div className="min-w-0 flex-1 pt-1">
          <h3 className="text-heading leading-tight font-semibold">
            <button
              type="button"
              className="text-left hover:underline"
              onClick={() => {
                openDialog({ type: "details", kind: "chapter", id: chapter.id });
              }}
            >
              {name}
            </button>
          </h3>
          {chapter.subtitle ? <p className="text-xs text-ink-muted">{chapter.subtitle}</p> : null}
          <p className="text-xs text-ink-muted">
            {sceneCount === 1 ? "1 scene" : `${String(sceneCount)} scenes`}
          </p>
          {showSummaries && chapter.summary && !isCollapsed ? (
            <p className="mt-1 whitespace-pre-line text-ink-muted">{chapter.summary}</p>
          ) : null}
        </div>
        <NodeMenu
          kind="chapter"
          node={chapter}
          name={name}
          parentId={act.id}
          splitTarget={index > 0 ? { kind: "act", parent: act } : undefined}
        />
      </div>
      <div
        ref={bodyRef}
        id={bodyId}
        hidden={isCollapsed}
        className={cn(
          "flex flex-1 flex-col gap-2",
          layout === "grid" ? "p-2" : "ml-14",
          over && "rounded-[var(--radius-control)] bg-accent-wash",
        )}
      >
        {sceneCount > 0 ? (
          <ol
            aria-label={`Scenes in ${name}`}
            className={cn(
              rows ? cn("grid gap-2", GRID_COLUMNS[cardSize]) : "flex flex-col",
              layout === "grid" ? "gap-2" : "gap-0",
            )}
          >
            {chapter.scenes.map((scene, i) => (
              <SceneItem
                key={scene.id}
                scene={scene}
                chapter={chapter}
                index={i}
                layout={layout === "grid" ? "card" : "row"}
              />
            ))}
          </ol>
        ) : (
          <p className="px-1 text-xs text-ink-muted">No scenes yet.</p>
        )}
        {canWrite ? (
          <AddButton
            onClick={() => {
              void store.createScene(chapter.id);
            }}
          >
            Add scene to {name}
          </AddButton>
        ) : null}
      </div>
    </li>
  );
}

const GRID_COLUMNS = {
  compact: "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 2xl:grid-cols-5",
  normal: "grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4",
  large: "grid-cols-1 xl:grid-cols-2 2xl:grid-cols-3",
} as const;

function ActBlock({ act, layout }: { act: ActDto; layout: "grid" | "outline" }) {
  const {
    canReorder,
    canWrite,
    collapsed,
    numbers,
    showSummaries,
    arrangement,
    cardSize,
    openDialog,
    store,
  } = usePlan();
  const ref = useRef<HTMLElement>(null);
  const handleRef = useRef<HTMLSpanElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const name = actName(act, numbers.acts);
  const { dragging, edge } = useSortable(ref, handleRef, "act", act.id, "y", canReorder);
  const over = useDropParent(bodyRef, "chapter", act.id, canReorder);
  const isCollapsed = collapsed.has(act.id);
  const bodyId = `act-body-${act.id}`;
  const headingId = `act-heading-${act.id}`;
  return (
    <section
      ref={ref}
      data-testid="act"
      aria-labelledby={headingId}
      className={cn("relative flex flex-col gap-2", dragging && "opacity-40")}
    >
      <DropLine edge={edge} axis="y" />
      <div className="flex items-start gap-1 border-b border-rule pb-2">
        <DragHandle handleRef={handleRef} name={name} show={canReorder} />
        <CollapseButton id={act.id} name={name} controls={bodyId} />
        <div className="min-w-0 flex-1 pt-0.5">
          <h2 id={headingId} className="text-xl leading-tight font-semibold">
            <button
              type="button"
              className="text-left hover:underline"
              onClick={() => {
                openDialog({ type: "details", kind: "act", id: act.id });
              }}
            >
              {name}
            </button>
          </h2>
          {showSummaries && act.summary && !isCollapsed ? (
            <p className="mt-1 max-w-prose whitespace-pre-line text-ink-muted">{act.summary}</p>
          ) : null}
        </div>
        <NodeMenu kind="act" node={act} name={name} parentId={act.id} />
      </div>
      <div
        ref={bodyRef}
        id={bodyId}
        hidden={isCollapsed}
        className={cn(
          "flex flex-col gap-3",
          layout === "outline" && "ml-7",
          over && "rounded-[var(--radius-panel)] bg-accent-wash p-1",
        )}
      >
        {act.chapters.length > 0 ? (
          <ol
            aria-label={`Chapters in ${name}`}
            className={cn(
              layout === "grid" && arrangement === "columns"
                ? cn("grid gap-3", GRID_COLUMNS[cardSize])
                : "flex flex-col gap-2",
            )}
          >
            {act.chapters.map((chapter, i) => (
              <ChapterBlock
                key={chapter.id}
                chapter={chapter}
                act={act}
                index={i}
                layout={layout}
              />
            ))}
          </ol>
        ) : (
          <p className="text-xs text-ink-muted">No chapters yet.</p>
        )}
        {canWrite ? (
          <div>
            <AddButton
              onClick={() => {
                void store.createChapter(act.id);
              }}
            >
              Add chapter to {name}
            </AddButton>
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function StructureView({
  structure,
  layout,
}: {
  structure: StructureDto;
  layout: "grid" | "outline";
}) {
  return (
    <div data-testid={`plan-${layout}`} className="flex flex-col gap-8">
      {structure.acts.map((act) => (
        <ActBlock key={act.id} act={act} layout={layout} />
      ))}
    </div>
  );
}

/** Scene card appearance (PLN-011): size, arrangement and detected Codex entries. */
export function CardSettings() {
  const { layout, updateLayout } = useLayout();
  const plan = layout.plan;
  return (
    <Menu
      label="Card settings"
      trigger={
        <Button variant="ghost" icon={<SlidersHorizontal size={16} aria-hidden />}>
          Cards
        </Button>
      }
    >
      <MenuLabel>Card size</MenuLabel>
      {(
        [
          ["compact", "Compact"],
          ["normal", "Normal"],
          ["large", "Large"],
        ] as const
      ).map(([value, label]) => (
        <MenuItem
          key={value}
          checked={plan.cardSize === value}
          onSelect={() => {
            updateLayout({ plan: { cardSize: value } });
          }}
        >
          {label}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuLabel>Arrange chapters</MenuLabel>
      {(
        [
          ["columns", "Side by side"],
          ["rows", "One per row"],
        ] as const
      ).map(([value, label]) => (
        <MenuItem
          key={value}
          checked={plan.arrangement === value}
          onSelect={() => {
            updateLayout({ plan: { arrangement: value } });
          }}
        >
          {label}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem
        checked={plan.mentions}
        onSelect={() => {
          updateLayout({ plan: { mentions: !plan.mentions } });
        }}
      >
        Show detected Codex entries
      </MenuItem>
    </Menu>
  );
}
