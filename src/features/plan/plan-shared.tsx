"use client";

import type { MatrixDto } from "@/shared/schemas/codex.ts";
import {
  draggable,
  dropTargetForElements,
} from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import {
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  Archive,
  Copy,
  MoreHorizontal,
  Pencil,
  Plus,
  Scissors,
} from "lucide-react";
import { createContext, useContext, useEffect, useState, type RefObject } from "react";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { Menu, MenuItem, MenuSeparator } from "@/components/ui/menu.tsx";
import { stepTarget, type AnyNode, type DropEdge } from "@/features/plan/structure-ops.ts";
import type { StructureStore } from "@/features/plan/use-structure.ts";
import type { LabelColor, NodeKind, StructureDto } from "@/shared/schemas/structure.ts";

// Shared pieces of the Plan workspace: context, drag and drop, and the node menu that
// gives every drag action a keyboard equivalent (PLN-005).

export type PlanDialog =
  | { type: "details"; kind: NodeKind; id: string }
  | { type: "move"; kind: NodeKind; id: string }
  | { type: "labels" }
  | { type: "archive" }
  | { type: "templates" }
  | { type: "outline" }
  | { type: "import" };

export interface PlanContextValue {
  store: StructureStore;
  /** The full structure (unfiltered), for positions and move targets. */
  structure: StructureDto;
  numbers: { acts: Map<string, number>; chapters: Map<string, number> };
  canWrite: boolean;
  /** Reordering is only offered on the unfiltered view, so positions are unambiguous. */
  canReorder: boolean;
  showSummaries: boolean;
  /** Scene card appearance (PLN-011). */
  cardSize: "compact" | "normal" | "large";
  arrangement: "columns" | "rows";
  showMentions: boolean;
  /** Codex presence per scene (ADR-074), for POV names and detected entries on cards. */
  matrix: MatrixDto | null;
  openDialog: (dialog: PlanDialog) => void;
  collapsed: Set<string>;
  toggleCollapsed: (id: string) => void;
}

export const PlanContext = createContext<PlanContextValue | null>(null);

export function usePlan(): PlanContextValue {
  const value = useContext(PlanContext);
  if (!value) throw new Error("usePlan must be used inside the Plan workspace.");
  return value;
}

export const LABEL_SWATCH: Record<LabelColor, string> = {
  madder: "var(--label-madder)",
  ochre: "var(--label-ochre)",
  moss: "var(--label-moss)",
  verdigris: "var(--label-verdigris)",
  indigo: "var(--label-indigo)",
  plum: "var(--label-plum)",
  slate: "var(--label-slate)",
  rust: "var(--label-rust)",
  sand: "var(--label-sand)",
  graphite: "var(--label-graphite)",
};

// ----- Drag and drop (ADR-047) --------------------------------------------------------------

export interface DragData {
  [key: string | symbol]: unknown;
  plan: "node";
  kind: NodeKind;
  id: string;
}

export interface DropNodeData {
  [key: string | symbol]: unknown;
  plan: "drop-node";
  kind: NodeKind;
  id: string;
  edge: DropEdge;
}

export interface DropParentData {
  [key: string | symbol]: unknown;
  plan: "drop-parent";
  /** The kind of child it accepts. */
  accepts: "chapter" | "scene";
  id: string;
}

export function isDragData(value: Record<string | symbol, unknown>): value is DragData {
  return value.plan === "node";
}

function edgeOf(element: Element, clientX: number, clientY: number, axis: "x" | "y"): DropEdge {
  const rect = element.getBoundingClientRect();
  return axis === "y"
    ? clientY < rect.top + rect.height / 2
      ? "before"
      : "after"
    : clientX < rect.left + rect.width / 2
      ? "before"
      : "after";
}

/**
 * Makes an element draggable by its handle and a drop target for siblings of the same
 * kind. Returns whether it is being dragged and which edge a dragged sibling is over.
 */
export function useSortable(
  ref: RefObject<HTMLElement | null>,
  handleRef: RefObject<HTMLElement | null>,
  kind: NodeKind,
  id: string,
  axis: "x" | "y",
  enabled: boolean,
): { dragging: boolean; edge: DropEdge | null } {
  const [dragging, setDragging] = useState(false);
  const [edge, setEdge] = useState<DropEdge | null>(null);
  useEffect(() => {
    const element = ref.current;
    const handle = handleRef.current;
    if (!element || !handle || !enabled) return;
    return combine(
      draggable({
        element,
        dragHandle: handle,
        getInitialData: (): DragData => ({ plan: "node", kind, id }),
        onDragStart: () => {
          setDragging(true);
        },
        onDrop: () => {
          setDragging(false);
        },
      }),
      dropTargetForElements({
        element,
        canDrop: ({ source }) =>
          isDragData(source.data) && source.data.kind === kind && source.data.id !== id,
        getData: ({ input }): DropNodeData => ({
          plan: "drop-node",
          kind,
          id,
          edge: edgeOf(element, input.clientX, input.clientY, axis),
        }),
        onDrag: ({ self }) => {
          setEdge((self.data as unknown as DropNodeData).edge);
        },
        onDragLeave: () => {
          setEdge(null);
        },
        onDrop: () => {
          setEdge(null);
        },
      }),
    );
  }, [axis, enabled, handleRef, id, kind, ref]);
  return { dragging, edge };
}

/** A container (chapter body, act body) that accepts children dropped onto its free space. */
export function useDropParent(
  ref: RefObject<HTMLElement | null>,
  accepts: "chapter" | "scene",
  id: string,
  enabled: boolean,
): boolean {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || !enabled) return;
    return dropTargetForElements({
      element,
      canDrop: ({ source }) => isDragData(source.data) && source.data.kind === accepts,
      getData: (): DropParentData => ({ plan: "drop-parent", accepts, id }),
      onDragEnter: () => {
        setOver(true);
      },
      onDragLeave: () => {
        setOver(false);
      },
      onDrop: () => {
        setOver(false);
      },
    });
  }, [accepts, enabled, id, ref]);
  return over;
}

/** The accent line showing where a dragged item will land. */
export function DropLine({ edge, axis }: { edge: DropEdge | null; axis: "x" | "y" }) {
  if (!edge) return null;
  const position =
    axis === "y"
      ? edge === "before"
        ? "-top-1.5 inset-x-0 h-0.5"
        : "-bottom-1.5 inset-x-0 h-0.5"
      : edge === "before"
        ? "-left-1.5 inset-y-0 w-0.5"
        : "-right-1.5 inset-y-0 w-0.5";
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute rounded-full bg-accent ${position}`}
    />
  );
}

// ----- Node menu ----------------------------------------------------------------------------

const NOUN: Record<NodeKind, string> = { act: "act", chapter: "chapter", scene: "scene" };

export function NodeMenu({
  kind,
  node,
  name,
  parentId,
  splitTarget,
}: {
  kind: NodeKind;
  node: AnyNode;
  name: string;
  /** For "Add … after": the parent to add a sibling to. */
  parentId: string;
  /** For scenes and chapters: split the parent before this node (absent for the first). */
  splitTarget?: { kind: "act" | "chapter"; parent: AnyNode } | undefined;
}) {
  const { store, structure, canWrite, canReorder, openDialog } = usePlan();
  if (!canWrite) return null;
  const up = canReorder ? stepTarget(structure, kind, node.id, -1) : null;
  const down = canReorder ? stepTarget(structure, kind, node.id, 1) : null;
  return (
    <Menu
      label={`Actions for ${name}`}
      trigger={
        <IconButton
          label={`Actions for ${name}`}
          icon={<MoreHorizontal size={16} aria-hidden />}
          tooltip={false}
        />
      }
    >
      <MenuItem
        icon={<Pencil size={16} aria-hidden />}
        opensDialog
        onSelect={() => {
          openDialog({ type: "details", kind, id: node.id });
        }}
      >
        Edit details…
      </MenuItem>
      <MenuItem
        icon={<Plus size={16} aria-hidden />}
        onSelect={() => {
          if (kind === "act") void store.createAct(node.id);
          else if (kind === "chapter") void store.createChapter(parentId, node.id);
          else void store.createScene(parentId, node.id);
        }}
      >
        Add {NOUN[kind]} after
      </MenuItem>
      {canReorder ? (
        <>
          <MenuSeparator />
          {up ? (
            <MenuItem
              icon={<ArrowUp size={16} aria-hidden />}
              onSelect={() => {
                void store.move(kind, node.id, up);
              }}
            >
              Move up
            </MenuItem>
          ) : null}
          {down ? (
            <MenuItem
              icon={<ArrowDown size={16} aria-hidden />}
              onSelect={() => {
                void store.move(kind, node.id, down);
              }}
            >
              Move down
            </MenuItem>
          ) : null}
          <MenuItem
            icon={<ArrowRightLeft size={16} aria-hidden />}
            opensDialog
            onSelect={() => {
              openDialog({ type: "move", kind, id: node.id });
            }}
          >
            Move to…
          </MenuItem>
        </>
      ) : null}
      <MenuSeparator />
      <MenuItem
        icon={<Copy size={16} aria-hidden />}
        onSelect={() => {
          void store.duplicate(kind, node);
        }}
      >
        Duplicate
      </MenuItem>
      {splitTarget ? (
        <MenuItem
          icon={<Scissors size={16} aria-hidden />}
          onSelect={() => {
            void store.split(splitTarget.kind, splitTarget.parent, node.id);
          }}
        >
          Split {splitTarget.kind} before this {NOUN[kind]}
        </MenuItem>
      ) : null}
      <MenuItem
        icon={<Archive size={16} aria-hidden />}
        onSelect={() => {
          void store.archive(kind, node);
        }}
      >
        Archive {NOUN[kind]}
      </MenuItem>
    </Menu>
  );
}
