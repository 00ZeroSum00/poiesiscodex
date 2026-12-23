"use client";

import { useEffect, useRef } from "react";
import { LABEL_SWATCH } from "@/features/plan/plan-shared.tsx";
import {
  PARENT_ROLE_LABEL,
  lifeYears,
  type FamilyIndex,
  type KinDto,
  type ParentRole,
  type PlacedNode,
  type TreeLayout,
} from "@/shared/genealogy/family.ts";

// The family tree drawing (P14-08, P17-04): ancestors above the chosen person, descendants
// below, entered siblings beside them. Biological links are solid lines, adoptive and other
// links dashed, step links finely dashed; full siblings solid, half-siblings dashed,
// step-siblings dotted (each also named in the card's accessible name, so the style is never
// the only sign). Partners and their status are written on each card. A card chooses that
// person; the chosen person's card opens their entry.

const CARD_W = 172;
const CARD_H = 66;
const COL = 192;
const ROW = 116;
const PAD = 12;

function lineStyle(role: ParentRole | null) {
  if (role === "parent_other")
    return { stroke: "var(--accent)", strokeWidth: 2, strokeDasharray: "7 4" };
  if (role === "parent_step")
    return { stroke: "var(--accent)", strokeWidth: 2, strokeDasharray: "3 3" };
  return { stroke: "var(--ink-muted)", strokeWidth: 1.75 };
}

function siblingStyle(role: KinDto["role"]) {
  if (role === "half_sibling")
    return { stroke: "var(--ink-muted)", strokeWidth: 1.75, strokeDasharray: "7 4" };
  if (role === "step_sibling")
    return { stroke: "var(--ink-muted)", strokeWidth: 1.75, strokeDasharray: "2 3" };
  return { stroke: "var(--ink-muted)", strokeWidth: 1.75 };
}

/** “married to Ben, divorced from Cal”, worded from this person with the chosen words. */
export function partnerText(index: FamilyIndex, personId: string): string {
  return (index.partnerLinks.get(personId) ?? [])
    .map((kin) => `${kin.label.charAt(0).toLowerCase()}${kin.label.slice(1)} ${index.name(kin.id)}`)
    .join(", ");
}

export function FamilyTreeDrawing({
  index,
  layout,
  rootId,
  onChoose,
  onOpen,
}: {
  index: FamilyIndex;
  layout: TreeLayout;
  rootId: string;
  onChoose: (id: string) => void;
  onOpen: (id: string) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const width = layout.width * COL - (COL - CARD_W) + PAD * 2;
  const height = (layout.maxRow - layout.minRow) * ROW + CARD_H + PAD * 2;
  const left = (p: PlacedNode) => PAD + p.x * COL;
  const top = (p: PlacedNode) => PAD + (p.row - layout.minRow) * ROW;
  const byKey = new Map(layout.nodes.map((p) => [p.node.key, p]));
  const root = layout.nodes.find((p) => p.row === 0 && !p.sibling);

  // Bring the chosen person into the middle of the frame.
  useEffect(() => {
    const el = frame.current;
    if (!el || !root) return;
    el.scrollLeft = Math.max(0, left(root) + CARD_W / 2 - el.clientWidth / 2);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the person or layout changes
  }, [rootId, layout]);

  return (
    <div className="flex flex-col gap-2">
      <div
        ref={frame}
        className="max-h-[70vh] overflow-auto rounded-[var(--radius-panel)] border border-rule bg-surface"
        data-testid="family-frame"
      >
        <svg
          role="group"
          aria-label={`Family tree of ${index.name(rootId)}`}
          width={width}
          height={height}
          viewBox={`0 0 ${String(width)} ${String(height)}`}
          className="mx-auto block"
        >
          <defs>
            <clipPath id="family-card-text">
              <rect x={6} y={0} width={CARD_W - 12} height={CARD_H} />
            </clipPath>
          </defs>
          <g aria-hidden="true">
            {layout.nodes.map((p) => {
              const from = p.from ? byKey.get(p.from) : undefined;
              if (!from) return null;
              if (p.sibling) {
                const y = top(p) + CARD_H / 2;
                return (
                  <path
                    key={`line:${p.node.key}`}
                    data-link={p.sibling.role}
                    d={`M${String(left(from) + CARD_W)},${String(y)} H${String(left(p))}`}
                    fill="none"
                    {...siblingStyle(p.sibling.role)}
                  >
                    <title>
                      {`${index.name(p.node.personId)}: ${p.sibling.label} ${index.name(rootId)}`}
                    </title>
                  </path>
                );
              }
              const upper = p.row < from.row ? p : from;
              const lower = upper === p ? from : p;
              const x1 = left(upper) + CARD_W / 2;
              const y1 = top(upper) + CARD_H;
              const x2 = left(lower) + CARD_W / 2;
              const y2 = top(lower);
              const mid = (y1 + y2) / 2;
              return (
                <path
                  key={`line:${p.node.key}`}
                  data-link={p.node.role ?? ""}
                  d={`M${String(x1)},${String(y1)} V${String(mid)} H${String(x2)} V${String(y2)}`}
                  fill="none"
                  {...lineStyle(p.node.role)}
                >
                  <title>
                    {`${index.name(upper.node.personId)} → ${index.name(lower.node.personId)} (${PARENT_ROLE_LABEL[p.node.role ?? "parent_biological"]})`}
                  </title>
                </path>
              );
            })}
          </g>
          {layout.nodes.map((p) => {
            const person = index.people.get(p.node.personId);
            if (!person) return null;
            const isRoot = p.row === 0 && !p.sibling;
            const from = p.from ? byKey.get(p.from) : undefined;
            const years = lifeYears(person);
            const partnerLine = partnerText(index, person.id);
            // A sibling card says how the chosen person sees them: “half-sister of Ada”.
            const sibling = p.sibling
              ? (index.siblingLinks.get(person.id) ?? []).find((kin) => kin.id === rootId)
              : undefined;
            const relation = sibling
              ? `${sibling.label.toLowerCase()} ${index.name(rootId)}`
              : from && p.node.role
                ? `${PARENT_ROLE_LABEL[p.node.role]} ${p.row < 0 ? "parent" : "child"} of ${index.name(from.node.personId)}`
                : "";
            // The card's own lines come first, in order, so its visible text is part of its
            // spoken name (WCAG 2.5.3).
            const detail = [
              // A sibling's card says how they are related, in words as well as the line.
              sibling ? relation : "",
              years,
              p.node.repeat ? "shown elsewhere" : "",
              p.node.more ? "more not shown" : "",
            ]
              .filter(Boolean)
              .join(", ");
            const label = [
              person.name,
              detail,
              partnerLine,
              sibling ? "" : relation,
              isRoot ? "open in the Codex" : "show their tree",
            ]
              .filter(Boolean)
              .join(", ");
            const act = () => {
              if (isRoot) onOpen(person.id);
              else onChoose(person.id);
            };
            return (
              <g
                key={p.node.key}
                role="button"
                tabIndex={0}
                aria-label={label}
                data-person={person.id}
                transform={`translate(${String(left(p))},${String(top(p))})`}
                className="cursor-pointer"
                onClick={act}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    act();
                  }
                }}
              >
                <rect
                  width={CARD_W}
                  height={CARD_H}
                  rx={8}
                  fill={isRoot ? "var(--accent-wash)" : "var(--paper)"}
                  stroke={isRoot ? "var(--accent)" : "var(--rule)"}
                  strokeWidth={isRoot ? 2 : 1}
                  strokeDasharray={p.node.repeat ? "4 3" : undefined}
                />
                {person.color ? (
                  <rect
                    x={0}
                    y={CARD_H - 4}
                    width={CARD_W}
                    height={4}
                    rx={2}
                    fill={LABEL_SWATCH[person.color]}
                  />
                ) : null}
                {/* Full words, cropped to the card, so the visible text is always part of
                    the card's spoken name. */}
                <g clipPath="url(#family-card-text)">
                  <text x={10} y={20} fontSize={13} fontWeight={600} fill="var(--ink)">
                    {`${person.name} `}
                  </text>
                  <text x={10} y={37} fontSize={11} fill="var(--ink-muted)">
                    {detail}{" "}
                  </text>
                  {partnerLine ? (
                    <text x={10} y={53} fontSize={11} fill="var(--ink-muted)">
                      {`${partnerLine} `}
                    </text>
                  ) : null}
                </g>
              </g>
            );
          })}
        </svg>
      </div>
      <div
        className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-ink-muted"
        role="group"
        aria-label="Legend"
      >
        <span className="flex items-center gap-1.5">
          <svg width="30" height="10" aria-hidden="true">
            <line x1="1" y1="5" x2="29" y2="5" {...lineStyle("parent_biological")} />
          </svg>
          Biological parent and child
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="30" height="10" aria-hidden="true">
            <line x1="1" y1="5" x2="29" y2="5" {...lineStyle("parent_other")} />
          </svg>
          Adoptive or other parent and child
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="30" height="10" aria-hidden="true">
            <line x1="1" y1="5" x2="29" y2="5" {...lineStyle("parent_step")} />
          </svg>
          Step-parent and stepchild
        </span>
        <span className="flex items-center gap-1.5">
          <svg width="30" height="10" aria-hidden="true">
            <line x1="1" y1="5" x2="29" y2="5" {...siblingStyle("half_sibling")} />
          </svg>
          Half-siblings (beside the person; full siblings solid, step-siblings dotted)
        </span>
        <span>Partners and their status (engaged, married, divorced) are written on each card</span>
        <span>Dashed card: shown elsewhere in this tree</span>
      </div>
    </div>
  );
}
