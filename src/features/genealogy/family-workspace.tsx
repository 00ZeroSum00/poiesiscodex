"use client";

import { Segmented } from "@/components/ui/segmented.tsx";
import { CircleAlert, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { SelectField } from "@/components/ui/field.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { WorldNav } from "@/features/chronology/chronology-workspace.tsx";
import { useOptionalCodex } from "@/features/codex/codex-context.tsx";
import { FamilyTreeDrawing, partnerText } from "@/features/genealogy/family-tree-drawing.tsx";
import {
  FamilyIndex,
  MAX_GENERATIONS,
  PARENT_ROLE_LABEL,
  buildTree,
  familyProblems,
  layoutTrees,
  lifeYears,
  type FamilyDto,
  type KinDto,
  type TreeNode,
} from "@/shared/genealogy/family.ts";

// World → Family trees (P14-08, ADR-130, EXN-006): pick a person and see their ancestors and
// descendants with partners and life years, drawn as a tree or written as an indented list
// (the same trees). Entered siblings are drawn beside the person; partners carry their status;
// cousins, aunts/uncles, nieces/nephews, grandparents and grandchildren entered directly are
// listed under Other relatives (P17-04, ADR-138), never used to place anyone. Problems in the family links (impossible ancestry, loops through adoptive
// links, more than two biological parents) are listed above both.

type ViewMode = "tree" | "list";

export function FamilyWorkspace({
  novelId,
  initialPersonId,
}: {
  novelId: string;
  initialPersonId: string | null;
}) {
  const codex = useOptionalCodex();
  const revision = codex?.revision ?? 0;
  const router = useRouter();
  const [data, setData] = useState<FamilyDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(initialPersonId);
  const [generations, setGenerations] = useState(3);
  const [mode, setMode] = useState<ViewMode>("tree");
  const latest = useRef(0);

  const load = useCallback(() => {
    const request = ++latest.current;
    apiFetch<FamilyDto>(`/novels/${novelId}/family`)
      .then((result) => {
        if (request !== latest.current) return;
        setData(result);
        setLoadError(null);
      })
      .catch((error: unknown) => {
        if (request !== latest.current) return;
        setLoadError(errorMessage(error, "The family trees could not be loaded."));
      });
  }, [novelId]);

  useEffect(() => {
    load();
  }, [load, revision]);

  const index = useMemo(() => (data ? new FamilyIndex(data) : null), [data]);
  const people = useMemo(() => index?.sorted() ?? [], [index]);
  const problems = useMemo(() => (index ? familyProblems(index) : []), [index]);
  // The chosen person, or the first by name when none (or they have left the family).
  const rootId = chosen && index?.people.has(chosen) ? chosen : (people[0]?.id ?? null);
  const trees = useMemo(() => {
    if (!index || !rootId) return null;
    const up = buildTree(index, rootId, "up", generations);
    const down = buildTree(index, rootId, "down", generations);
    return { up, down, layout: layoutTrees(up, down, index.siblingLinks.get(rootId) ?? []) };
  }, [index, rootId, generations]);

  const open = (id: string) => {
    if (codex) codex.openEntry(id);
    else router.push(`/novels/${novelId}/write?openEntry=${encodeURIComponent(id)}`);
  };
  const root = rootId ? index?.people.get(rootId) : undefined;

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-6 sm:px-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-title font-semibold">Family trees</h1>
        <p className="max-w-prose text-ink-muted">
          Ancestors and descendants from the family roles on Codex relations, with birth and death
          years from the Chronology.
        </p>
      </div>
      <WorldNav novelId={novelId} current="family" />

      {loadError ? (
        <p role="alert" className="text-danger">
          {loadError}{" "}
          <Button variant="ghost" onClick={load}>
            Try again
          </Button>
        </p>
      ) : data === null || !index ? (
        <p className="text-ink-muted">Loading the family trees…</p>
      ) : people.length === 0 || !root || !trees ? (
        <div className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-dashed border-rule p-4 text-ink-muted">
          <p>
            No family links yet. Open a Codex entry, and on its Relations tab give a relation a
            Family role (such as parent, child, sibling or partner).
          </p>
          <Link className="self-start underline" href={`/novels/${novelId}/write`}>
            Go to Write
          </Link>
        </div>
      ) : (
        <>
          {problems.length > 0 ? (
            <section
              aria-labelledby="family-problems"
              className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-rule p-3"
            >
              <h2 id="family-problems" className="font-medium">
                Problems in the family links
              </h2>
              <ul className="flex flex-col gap-2 text-sm">
                {problems.map((problem) => (
                  <li key={`${problem.kind}:${problem.personIds.join(",")}`} className="flex gap-2">
                    {problem.severity === "danger" ? (
                      <CircleAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-danger" />
                    ) : (
                      <TriangleAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-warn" />
                    )}
                    <span className="flex flex-col items-start gap-1">
                      <span>
                        <span className="sr-only">
                          {problem.severity === "danger" ? "Error: " : "Note: "}
                        </span>
                        {problem.message}
                      </span>
                      <Button
                        variant="ghost"
                        onClick={() => {
                          setChosen(problem.personIds[0] ?? null);
                        }}
                      >
                        Show the tree of {index.name(problem.personIds[0] ?? "")}
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="flex flex-wrap items-end gap-3">
            <SelectField
              label="Person"
              value={root.id}
              onChange={(e) => {
                setChosen(e.target.value);
              }}
              options={people.map((p) => ({ value: p.id, label: p.name }))}
            />
            <SelectField
              label="Generations each way"
              value={String(generations)}
              onChange={(e) => {
                setGenerations(Number(e.target.value));
              }}
              options={Array.from({ length: MAX_GENERATIONS }, (_, i) => ({
                value: String(i + 1),
                label: String(i + 1),
              }))}
            />
            <Segmented
              legend="View"
              name="family-view"
              value={mode}
              onChange={setMode}
              options={[
                { value: "tree", label: "Tree" },
                { value: "list", label: "List" },
              ]}
            />
          </div>

          <section
            aria-labelledby="family-person"
            className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-rule pt-4"
          >
            <h2 id="family-person" className="text-lg font-semibold">
              {root.name}
            </h2>
            {lifeYears(root) ? <span className="text-ink-muted">{lifeYears(root)}</span> : null}
            <KinList
              index={index}
              kin={index.partnerLinks.get(root.id) ?? []}
              title="Partners"
              onChoose={setChosen}
            />
            <KinList
              index={index}
              kin={index.siblingLinks.get(root.id) ?? []}
              title="Siblings"
              onChoose={setChosen}
            />
            <Button
              variant="ghost"
              className="ml-auto"
              onClick={() => {
                open(root.id);
              }}
            >
              Open {root.name} in the Codex
            </Button>
          </section>

          <OtherRelatives
            index={index}
            name={root.name}
            kin={index.otherLinks.get(root.id) ?? []}
            onChoose={setChosen}
          />

          {mode === "tree" ? (
            <FamilyTreeDrawing
              index={index}
              layout={trees.layout}
              rootId={root.id}
              onChoose={setChosen}
              onOpen={open}
            />
          ) : (
            <div className="flex flex-col gap-4">
              <section aria-labelledby="family-ancestors">
                <h2 id="family-ancestors" className="font-medium">
                  Ancestors of {root.name}
                </h2>
                <TreeList
                  index={index}
                  nodes={trees.up.next}
                  direction="up"
                  onChoose={setChosen}
                  label={`Parents of ${root.name}`}
                />
              </section>
              <section aria-labelledby="family-descendants">
                <h2 id="family-descendants" className="font-medium">
                  Descendants of {root.name}
                </h2>
                <TreeList
                  index={index}
                  nodes={trees.down.next}
                  direction="down"
                  onChoose={setChosen}
                  label={`Children of ${root.name}`}
                />
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** “Partners: wife of Ben, ex-wife of Cal”: each name a button showing their tree. */
function KinList({
  index,
  kin,
  title,
  onChoose,
}: {
  index: FamilyIndex;
  kin: KinDto[];
  title: string;
  onChoose: (id: string) => void;
}) {
  if (kin.length === 0) return null;
  return (
    <span className="text-sm">
      {title}:{" "}
      {kin.map((k, i) => (
        <span key={k.id}>
          {i > 0 ? ", " : ""}
          {`${k.label.charAt(0).toLowerCase()}${k.label.slice(1)} `}
          <button
            type="button"
            className="underline"
            onClick={() => {
              onChoose(k.id);
            }}
          >
            {index.name(k.id)}
          </button>
        </span>
      ))}
    </span>
  );
}

/** Relatives entered directly (cousins, grandparents …): listed, never placed (ADR-138). */
function OtherRelatives({
  index,
  name,
  kin,
  onChoose,
}: {
  index: FamilyIndex;
  name: string;
  kin: KinDto[];
  onChoose: (id: string) => void;
}) {
  if (kin.length === 0) return null;
  return (
    <section aria-labelledby="family-other" className="flex flex-col gap-1">
      <h2 id="family-other" className="font-medium">
        Other relatives
      </h2>
      <p className="text-xs text-ink-muted">
        Entered directly on the relations; they are listed here, not placed in the tree.
      </p>
      <ul aria-label={`Other relatives of ${name}`} className="ml-4 list-disc pl-2 text-sm">
        {kin.map((k) => (
          <li key={k.id}>
            {`${name} is ${k.label.charAt(0).toLowerCase()}${k.label.slice(1)} `}
            <button
              type="button"
              className="font-medium hover:underline"
              onClick={() => {
                onChoose(k.id);
              }}
            >
              {index.name(k.id)}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The indented list: the same tree as the drawing, one nested list per generation. */
function TreeList({
  index,
  nodes,
  direction,
  onChoose,
  label,
}: {
  index: FamilyIndex;
  nodes: TreeNode[];
  direction: "up" | "down";
  onChoose: (id: string) => void;
  label: string;
}) {
  if (nodes.length === 0)
    return (
      <p className="text-sm text-ink-muted">
        {direction === "up" ? "No parents recorded." : "No children recorded."}
      </p>
    );
  return (
    <ul aria-label={label} className="ml-4 flex list-disc flex-col gap-1 pl-2 text-sm">
      {nodes.map((node) => {
        const person = index.people.get(node.personId);
        if (!person) return null;
        const role = node.role ? PARENT_ROLE_LABEL[node.role] : "";
        const years = lifeYears(person);
        return (
          <li key={node.key}>
            <button
              type="button"
              className="font-medium hover:underline"
              onClick={() => {
                onChoose(person.id);
              }}
            >
              {person.name}
            </button>
            {` — ${direction === "up" ? "parent" : "child"} (${role})`}
            {years ? `, ${years}` : ""}
            {partnerText(index, person.id) ? `; ${partnerText(index, person.id)}` : ""}
            {node.repeat ? " (already listed)" : ""}
            {node.more ? " (more generations not shown)" : ""}
            {node.next.length > 0 ? (
              <TreeList
                index={index}
                nodes={node.next}
                direction={direction}
                onChoose={onChoose}
                label={`${direction === "up" ? "Parents" : "Children"} of ${person.name}`}
              />
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
