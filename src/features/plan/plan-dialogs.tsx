"use client";

import { describeTemplate } from "@/shared/ui/template-text.ts";
import { SceneLinksFields } from "@/features/codex/scene-links.tsx";
import { Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import {
  apiFetch,
  conflictReason,
  errorMessage,
  newIdempotencyKey,
} from "@/features/api/client.ts";
import { ImportPanel } from "@/features/plan/import-panel.tsx";
import { LABEL_SWATCH, usePlan, type PlanDialog } from "@/features/plan/plan-shared.tsx";
import { OUTLINE_TEXT_MAX, parseOutline } from "@/shared/text/outline-parser.ts";
import {
  actName,
  allChapters,
  chapterName,
  locate,
  sceneName,
  type AnyNode,
} from "@/features/plan/structure-ops.ts";
import {
  LABEL_COLOR_NAME,
  LABEL_COLORS,
  SCENE_STATUS_LABEL,
  SCENE_STATUSES,
  type ArchivedItemDto,
  type LabelColor,
  type LabelDto,
  type NodeKind,
  type SceneDto,
  type SceneStatus,
  type TemplateDto,
} from "@/shared/schemas/structure.ts";

const NOUN: Record<NodeKind, string> = { act: "act", chapter: "chapter", scene: "scene" };

function nodeName(kind: NodeKind, node: AnyNode, numbers: ReturnType<typeof usePlan>["numbers"]) {
  if (kind === "act") return actName(node, numbers.acts);
  if (kind === "chapter") return chapterName(node, numbers.chapters);
  return sceneName(node);
}

// ----- Details (act, chapter, scene) --------------------------------------------------------

interface Draft {
  title: string;
  subtitle: string;
  summary: string;
  status: SceneStatus;
  povCharacter: string;
  /** "" = none (sent as null). */
  povEntryId: string;
  aiExcluded: boolean;
  labelIds: string[];
  referenceIds: string[];
}

function draftOf(node: AnyNode): Draft {
  const scene = node as Partial<SceneDto>;
  return {
    title: node.title,
    subtitle: "subtitle" in node ? node.subtitle : "",
    summary: node.summary,
    status: scene.status ?? "planned",
    povCharacter: scene.povCharacter ?? "",
    povEntryId: scene.povEntryId ?? "",
    aiExcluded: scene.aiExcluded ?? false,
    labelIds: scene.labelIds ?? [],
    referenceIds: scene.referenceIds ?? [],
  };
}

function changes(kind: NodeKind, before: Draft, after: Draft): Record<string, unknown> {
  const keys: (keyof Draft)[] =
    kind === "scene"
      ? [
          "title",
          "subtitle",
          "summary",
          "status",
          "povCharacter",
          "povEntryId",
          "aiExcluded",
          "labelIds",
          "referenceIds",
        ]
      : kind === "chapter"
        ? ["title", "subtitle", "summary"]
        : ["title", "summary"];
  const patch: Record<string, unknown> = {};
  for (const key of keys) {
    const a = before[key];
    const b = after[key];
    const same = Array.isArray(a) && Array.isArray(b) ? a.join() === b.join() : a === b;
    if (!same) patch[key] = key === "povEntryId" ? b || null : typeof b === "string" ? b.trim() : b;
  }
  return patch;
}

function DetailsForm({ kind, id, onClose }: { kind: NodeKind; id: string; onClose: () => void }) {
  const { store, structure, canWrite } = usePlan();
  const located = locate(structure, kind, id);
  const [snapshot] = useState(() => (located ? located.node : null));
  const [draft, setDraft] = useState<Draft>(() =>
    located
      ? draftOf(located.node)
      : draftOf({ id, title: "", summary: "", version: 1, archivedAt: null, chapters: [] }),
  );
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!snapshot)
    return <p className="text-ink-muted">This {NOUN[kind]} is no longer in the outline.</p>;

  const save = async (base: AnyNode) => {
    const patch = changes(kind, draftOf(snapshot), draft);
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    setBusy(true);
    setError(null);
    const outcome = await store.updateNode(kind, base, patch);
    setBusy(false);
    if (outcome.ok) onClose();
    else if (outcome.conflict) setConflict(true);
    else setError(outcome.message);
  };

  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void save(snapshot);
  };

  const latest = locate(structure, kind, id)?.node ?? null;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <fieldset disabled={!canWrite} className="flex flex-col gap-3">
        <TextField
          label="Title"
          value={draft.title}
          maxLength={200}
          onChange={(e) => {
            set("title", e.target.value);
          }}
        />
        {kind !== "act" ? (
          <TextField
            label="Subtitle"
            value={draft.subtitle}
            maxLength={200}
            onChange={(e) => {
              set("subtitle", e.target.value);
            }}
          />
        ) : null}
        <TextAreaField
          label="Summary"
          rows={4}
          value={draft.summary}
          maxLength={5000}
          onChange={(e) => {
            set("summary", e.target.value);
          }}
        />
        {kind === "scene" ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <SelectField
                label="Status"
                value={draft.status}
                options={SCENE_STATUSES.map((value) => ({
                  value,
                  label: SCENE_STATUS_LABEL[value],
                }))}
                onChange={(e) => {
                  set("status", e.target.value as SceneStatus);
                }}
              />
              <TextField
                label="Point of view"
                hint="As text; or link a Codex character below."
                value={draft.povCharacter}
                maxLength={200}
                onChange={(e) => {
                  set("povCharacter", e.target.value);
                }}
              />
            </div>
            <SceneLinksFields
              povEntryId={draft.povEntryId}
              referenceIds={draft.referenceIds}
              disabled={!canWrite}
              onPovChange={(value) => {
                set("povEntryId", value);
              }}
              onReferencesChange={(ids) => {
                set("referenceIds", ids);
              }}
            />
            <fieldset className="flex flex-col gap-1">
              <legend className="font-medium">Labels</legend>
              {structure.labels.length === 0 ? (
                <p className="text-xs text-ink-muted">
                  No labels yet. Add them from Labels in the toolbar.
                </p>
              ) : (
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  {structure.labels.map((label) => (
                    <label key={label.id} className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={draft.labelIds.includes(label.id)}
                        onChange={(e) => {
                          set(
                            "labelIds",
                            e.target.checked
                              ? structure.labels
                                  .map((l) => l.id)
                                  .filter((lid) => lid === label.id || draft.labelIds.includes(lid))
                              : draft.labelIds.filter((lid) => lid !== label.id),
                          );
                        }}
                      />
                      <span
                        aria-hidden
                        className="size-2.5 rounded-full"
                        style={{ background: LABEL_SWATCH[label.color] }}
                      />
                      {label.name}
                    </label>
                  ))}
                </div>
              )}
            </fieldset>
            <label className="inline-flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={draft.aiExcluded}
                onChange={(e) => {
                  set("aiExcluded", e.target.checked);
                }}
              />
              <span>
                Never send this scene to AI
                <span className="block text-xs text-ink-muted">
                  Applies to every AI feature once they exist. Export is separate.
                </span>
              </span>
            </label>
          </>
        ) : null}
      </fieldset>
      {conflict ? (
        <div role="alert" className="rounded-[var(--radius-control)] border border-danger p-3">
          <p className="font-medium">This {NOUN[kind]} was changed somewhere else.</p>
          <p className="text-ink-muted">
            Your edits are still here. The outline behind this dialog shows the latest version.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            {latest ? (
              <Button
                variant="primary"
                busy={busy}
                onClick={() => {
                  setConflict(false);
                  void save(latest);
                }}
              >
                Save my version
              </Button>
            ) : null}
            <Button variant="ghost" onClick={onClose}>
              Discard my edits
            </Button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          {canWrite ? "Cancel" : "Close"}
        </Button>
        {canWrite && !conflict ? (
          <Button type="submit" variant="primary" busy={busy}>
            Save
          </Button>
        ) : null}
      </div>
    </form>
  );
}

// ----- Move to… -----------------------------------------------------------------------------

function MoveForm({ kind, id, onClose }: { kind: NodeKind; id: string; onClose: () => void }) {
  const { store, structure, numbers } = usePlan();
  const located = locate(structure, kind, id);
  const parents = useMemo(() => {
    if (kind === "scene") {
      return structure.acts.flatMap((act) =>
        act.chapters.map((chapter) => ({
          id: chapter.id,
          label: `${actName(act, numbers.acts)} — ${chapterName(chapter, numbers.chapters)}`,
          children: chapter.scenes.map((scene) => ({ id: scene.id, label: sceneName(scene) })),
        })),
      );
    }
    if (kind === "chapter") {
      return structure.acts.map((act) => ({
        id: act.id,
        label: actName(act, numbers.acts),
        children: act.chapters.map((chapter) => ({
          id: chapter.id,
          label: chapterName(chapter, numbers.chapters),
        })),
      }));
    }
    return [
      {
        id: structure.novelId,
        label: "This novel",
        children: structure.acts.map((act) => ({ id: act.id, label: actName(act, numbers.acts) })),
      },
    ];
  }, [kind, numbers, structure]);
  const [parentId, setParentId] = useState(located?.parentId ?? parents[0]?.id ?? "");
  const siblings = (parents.find((parent) => parent.id === parentId)?.children ?? []).filter(
    (child) => child.id !== id,
  );
  const [after, setAfter] = useState<string>(() => {
    const index = located?.index ?? 0;
    return index === 0 ? "" : (located?.siblings[index - 1]?.id ?? "");
  });
  const [busy, setBusy] = useState(false);
  if (!located)
    return <p className="text-ink-muted">This {NOUN[kind]} is no longer in the outline.</p>;
  const validAfter = after === "" || siblings.some((s) => s.id === after) ? after : "";

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        void store
          .move(kind, id, { parentId, afterId: validAfter === "" ? null : validAfter })
          .then(() => {
            setBusy(false);
            onClose();
          });
      }}
    >
      {kind !== "act" ? (
        <SelectField
          label={kind === "scene" ? "Chapter" : "Act"}
          value={parentId}
          options={parents.map((parent) => ({ value: parent.id, label: parent.label }))}
          onChange={(e) => {
            setParentId(e.target.value);
            const children =
              parents
                .find((parent) => parent.id === e.target.value)
                ?.children.filter((c) => c.id !== id) ?? [];
            setAfter(children[children.length - 1]?.id ?? "");
          }}
        />
      ) : null}
      <SelectField
        label="Position"
        value={validAfter}
        options={[
          { value: "", label: "At the start" },
          ...siblings.map((s) => ({ value: s.id, label: `After “${s.label}”` })),
        ]}
        onChange={(e) => {
          setAfter(e.target.value);
        }}
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" busy={busy}>
          Move
        </Button>
      </div>
    </form>
  );
}

// ----- Labels -------------------------------------------------------------------------------

function LabelRow({ label }: { label: LabelDto }) {
  const { store } = usePlan();
  const [name, setName] = useState(label.name);
  const [color, setColor] = useState<LabelColor>(label.color);
  const [confirming, setConfirming] = useState(false);
  const dirty = name.trim() !== label.name || color !== label.color;
  return (
    <li className="flex flex-col gap-2 border-b border-rule py-2 last:border-b-0">
      <div className="flex items-end gap-2">
        <span
          aria-hidden
          className="mb-3 size-3 shrink-0 rounded-full"
          style={{ background: LABEL_SWATCH[color] }}
        />
        <div className="flex-1">
          <TextField
            label={`Name of label ${label.name}`}
            value={name}
            maxLength={60}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </div>
        <SelectField
          label={`Colour of label ${label.name}`}
          hideLabel
          value={color}
          options={LABEL_COLORS.map((value) => ({ value, label: LABEL_COLOR_NAME[value] }))}
          onChange={(e) => {
            setColor(e.target.value as LabelColor);
          }}
        />
        <IconButton
          label={`Delete label ${label.name}`}
          icon={<Trash2 size={16} aria-hidden />}
          tooltip={false}
          onClick={() => {
            setConfirming(true);
          }}
        />
      </div>
      {dirty ? (
        <div className="flex justify-end">
          <Button
            variant="secondary"
            onClick={() => {
              void store.updateLabel(label, {
                ...(name.trim() !== label.name ? { name: name.trim() } : {}),
                ...(color !== label.color ? { color } : {}),
              });
            }}
          >
            Save label
          </Button>
        </div>
      ) : null}
      {confirming ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-danger p-2"
        >
          <span className="flex-1">Delete “{label.name}”? It is removed from every scene.</span>
          <Button
            variant="ghost"
            onClick={() => {
              setConfirming(false);
            }}
          >
            Keep
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              void store.deleteLabel(label);
            }}
          >
            Delete label
          </Button>
        </div>
      ) : null}
    </li>
  );
}

function LabelsPanel() {
  const { store, structure } = usePlan();
  const [name, setName] = useState("");
  const [color, setColor] = useState<LabelColor>("verdigris");
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex max-h-[70vh] flex-col gap-3 overflow-y-auto">
      {structure.labels.length > 0 ? (
        <ul aria-label="Labels in this novel">
          {structure.labels.map((label) => (
            <LabelRow key={`${label.id}-${String(label.version)}`} label={label} />
          ))}
        </ul>
      ) : (
        <p className="text-ink-muted">
          No labels yet. Labels mark scenes by subplot, theme or anything you like.
        </p>
      )}
      <form
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim()) {
            setError("Enter a label name.");
            return;
          }
          void store.createLabel(name.trim(), color).then((outcome) => {
            if (outcome.ok) {
              setName("");
              setError(null);
            } else setError(outcome.message);
          });
        }}
      >
        <div className="flex-1">
          <TextField
            label="New label"
            value={name}
            maxLength={60}
            error={error ?? undefined}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </div>
        <SelectField
          label="Colour of new label"
          hideLabel
          value={color}
          options={LABEL_COLORS.map((value) => ({ value, label: LABEL_COLOR_NAME[value] }))}
          onChange={(e) => {
            setColor(e.target.value as LabelColor);
          }}
        />
        <Button type="submit" variant="primary">
          Add label
        </Button>
      </form>
    </div>
  );
}

// ----- Archive manager (PLN-014) ------------------------------------------------------------

function ArchivePanel() {
  const { store, structure, numbers, canWrite } = usePlan();
  const toast = useToast();
  const [items, setItems] = useState<ArchivedItemDto[] | null>(null);
  const [destinations, setDestinations] = useState<Record<string, string>>({});
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    let live = true;
    apiFetch<ArchivedItemDto[]>(`/novels/${structure.novelId}/structure/archived`)
      .then((list) => {
        if (live) setItems(list);
      })
      .catch((error: unknown) => {
        toast.show({
          title: "Couldn't load the archive",
          description: errorMessage(error),
          tone: "danger",
        });
      });
    return () => {
      live = false;
    };
  }, [generation, structure.novelId, toast]);

  if (!items) return <p className="text-ink-muted">Loading…</p>;
  if (items.length === 0)
    return (
      <p className="text-ink-muted">
        Nothing is archived. Archived acts, chapters and scenes appear here.
      </p>
    );

  const options = (kind: NodeKind) =>
    kind === "scene"
      ? allChapters(structure).map((chapter) => ({
          value: chapter.id,
          label: chapterName(chapter, numbers.chapters),
        }))
      : structure.acts.map((act) => ({ value: act.id, label: actName(act, numbers.acts) }));

  return (
    <ul aria-label="Archived items" className="flex max-h-[70vh] flex-col overflow-y-auto">
      {items.map((item) => {
        const title = item.title || `Untitled ${NOUN[item.kind]}`;
        const needsDestination = item.parent?.archived === true;
        const choices = options(item.kind);
        const destination = destinations[item.id] ?? choices[0]?.value ?? "";
        const contents = [
          item.contains.chapters ? `${String(item.contains.chapters)} chapters` : "",
          item.contains.scenes ? `${String(item.contains.scenes)} scenes` : "",
        ]
          .filter(Boolean)
          .join(", ");
        return (
          <li
            key={item.id}
            className="flex flex-col gap-2 border-b border-rule py-3 last:border-b-0"
          >
            <div>
              <p className="font-medium">
                <span className="mr-1 rounded-full border border-rule px-1.5 py-px text-xs text-ink-muted capitalize">
                  {item.kind}
                </span>
                {title}
              </p>
              <p className="text-xs text-ink-muted">
                Archived {new Date(item.archivedAt).toLocaleString()}
                {contents ? ` · contains ${contents}` : ""}
                {item.parent
                  ? ` · in ${item.parent.title || `untitled ${item.parent.kind}`}${needsDestination ? " (also archived)" : ""}`
                  : ""}
              </p>
            </div>
            {canWrite ? (
              needsDestination ? (
                choices.length > 0 ? (
                  <div className="flex items-end gap-2">
                    <div className="flex-1">
                      <SelectField
                        label={`Restore “${title}” into`}
                        value={destination}
                        options={choices}
                        onChange={(e) => {
                          setDestinations((d) => ({ ...d, [item.id]: e.target.value }));
                        }}
                      />
                    </div>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        void store.restore(item, destination).then(() => {
                          setGeneration((g) => g + 1);
                        });
                      }}
                    >
                      Restore here
                    </Button>
                  </div>
                ) : (
                  <p className="text-xs text-ink-muted">
                    Restore its {item.parent?.kind} first, or add a{" "}
                    {item.kind === "scene" ? "chapter" : "act"} to restore it into.
                  </p>
                )
              ) : (
                <div>
                  <Button
                    variant="secondary"
                    aria-label={`Restore ${title}`}
                    onClick={() => {
                      void store.restore(item).then(() => {
                        setGeneration((g) => g + 1);
                      });
                    }}
                  >
                    Restore
                  </Button>
                </div>
              )
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

// ----- Create from Outline (PLN-017, ADR-076) ----------------------------------------------

function plural(n: number, one: string, many: string) {
  return `${String(n)} ${n === 1 ? one : many}`;
}

const OUTLINE_EXAMPLE = `# Act One
The harbor wakes.
## The Arrival
- Mira lights the lantern
  She waits for the ferry.
- The storm breaks`;

function OutlinePanel({ onClose }: { onClose: () => void }) {
  const { store } = usePlan();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const parsed = useMemo(() => (text.trim() ? parseOutline(text) : null), [text]);
  const body = parsed?.body ?? null;
  return (
    <form
      className="flex max-h-[75vh] flex-col gap-3 overflow-y-auto"
      onSubmit={(event) => {
        event.preventDefault();
        if (!parsed?.body) return;
        setBusy(true);
        void store.createFromOutline(text, parsed.counts.scenes).then((outcome) => {
          setBusy(false);
          if (outcome.ok) onClose();
        });
      }}
    >
      <p className="text-ink-muted">
        Paste an outline. Lines starting with # become acts, ## chapters, and ### or list items
        scenes; plain lines below an item become its summary. Without headings, nested lists work
        the same way. Everything is added after the current outline; nothing is replaced.
      </p>
      <TextAreaField
        label="Outline text"
        value={text}
        rows={10}
        placeholder={OUTLINE_EXAMPLE}
        spellCheck={false}
        maxLength={OUTLINE_TEXT_MAX}
        onChange={(event) => {
          setText(event.target.value);
        }}
        className="font-mono text-xs"
      />
      <section aria-label="Preview" aria-live="polite" className="flex flex-col gap-2">
        {parsed === null ? null : parsed.error ? (
          <p role="alert" className="text-danger">
            {parsed.error}
          </p>
        ) : (
          <p className="font-medium" data-testid="outline-counts">
            Will add {plural(parsed.counts.acts, "act", "acts")},{" "}
            {plural(parsed.counts.chapters, "chapter", "chapters")} and{" "}
            {plural(parsed.counts.scenes, "scene", "scenes")}.
          </p>
        )}
        {parsed?.warnings.map((warning) => (
          <p key={warning} className="text-xs text-warn">
            {warning}
          </p>
        ))}
        {body ? (
          <ol className="max-h-64 overflow-y-auto rounded-[var(--radius-control)] border border-rule p-2 text-xs">
            {body.acts.map((act, a) => (
              <li key={`a${String(a)}`}>
                <span className="font-semibold">
                  {act.title || `Act ${String(a + 1)} (untitled)`}
                </span>
                <ol className="ml-4">
                  {act.chapters.map((chapter, c) => (
                    <li key={`c${String(c)}`}>
                      <span className="font-medium">{chapter.title || "Chapter (untitled)"}</span>
                      <ul className="ml-4 list-disc pl-3">
                        {chapter.scenes.map((scene, i) => (
                          <li key={`s${String(i)}`}>
                            {scene.title || (
                              <span className="italic text-ink-muted">Untitled scene</span>
                            )}
                            {scene.summary ? (
                              <span className="text-ink-muted">
                                {" "}
                                — {scene.summary.split("\n")[0]}
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ol>
        ) : null}
      </section>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!body} busy={busy}>
          Add to outline
        </Button>
      </div>
    </form>
  );
}

// ----- Templates (PLN-018) ------------------------------------------------------------------

function TemplatesPanel({ onClose }: { onClose: () => void }) {
  const { store, structure, canWrite } = usePlan();
  const toast = useToast();
  const [templates, setTemplates] = useState<TemplateDto[] | null>(null);
  const [generation, setGeneration] = useState(0);
  const [name, setName] = useState("");
  const [withSetup, setWithSetup] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    apiFetch<TemplateDto[]>("/templates")
      .then((list) => {
        if (live) setTemplates(list);
      })
      .catch((e: unknown) => {
        toast.show({
          title: "Couldn't load templates",
          description: errorMessage(e),
          tone: "danger",
        });
      });
    return () => {
      live = false;
    };
  }, [generation, toast]);

  const describe = describeTemplate;

  return (
    <div className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto">
      <p className="text-ink-muted">
        A template adds acts, chapters and scenes after what is already here. Nothing is replaced.
      </p>
      {templates === null ? (
        <p className="text-ink-muted">Loading…</p>
      ) : (
        <ul aria-label="Outline templates" className="flex flex-col">
          {templates.map((template) => (
            <li
              key={template.id}
              className="flex flex-col gap-1 border-b border-rule py-2 last:border-b-0"
            >
              <div className="flex items-start gap-2">
                <div className="flex-1">
                  <p className="font-medium">
                    {template.name}
                    {template.builtIn ? (
                      <span className="ml-1 text-xs font-normal text-ink-muted">Built in</span>
                    ) : null}
                  </p>
                  {template.description ? (
                    <p className="text-ink-muted">{template.description}</p>
                  ) : null}
                  <p className="text-xs text-ink-muted">{describe(template)}</p>
                </div>
                {canWrite ? (
                  <Button
                    variant="secondary"
                    aria-label={`Add to outline: ${template.name}`}
                    onClick={() => {
                      void store.applyTemplate(template).then((o) => {
                        if (o.ok) onClose();
                      });
                    }}
                  >
                    Add to outline
                  </Button>
                ) : null}
                {canWrite && !template.builtIn ? (
                  <IconButton
                    label={`Delete template ${template.name}`}
                    tooltip={false}
                    icon={<Trash2 size={16} aria-hidden />}
                    onClick={() => {
                      setConfirmDelete(template.id);
                    }}
                  />
                ) : null}
              </div>
              {confirmDelete === template.id ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-danger p-2"
                >
                  <span className="flex-1">
                    Delete the template “{template.name}”? Novels made from it are not affected.
                  </span>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setConfirmDelete(null);
                    }}
                  >
                    Keep
                  </Button>
                  <Button
                    variant="danger"
                    onClick={() => {
                      void apiFetch(`/templates/${template.id}`, { method: "DELETE" })
                        .then(() => {
                          setConfirmDelete(null);
                          setGeneration((g) => g + 1);
                        })
                        .catch((e: unknown) => {
                          toast.show({
                            title: "Couldn't delete the template",
                            description: errorMessage(e),
                            tone: "danger",
                          });
                        });
                    }}
                  >
                    Delete template
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canWrite && structure.acts.length > 0 ? (
        <form
          className="flex flex-wrap items-end gap-2 border-t border-rule pt-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim()) {
              setError("Enter a name.");
              return;
            }
            apiFetch<TemplateDto>("/templates", {
              method: "POST",
              body: {
                name: name.trim(),
                fromNovelId: structure.novelId,
                includeSetup: withSetup,
              },
              headers: { "idempotency-key": newIdempotencyKey() },
            })
              .then((t) => {
                setName("");
                setError(null);
                setGeneration((g) => g + 1);
                toast.show({
                  title: "Template saved",
                  description: `${t.name}: ${describe(t)}.`,
                  tone: "ok",
                });
              })
              .catch((e: unknown) => {
                setError(
                  conflictReason(e) === "template_exists"
                    ? "You already have a template with that name."
                    : errorMessage(e),
                );
              });
          }}
        >
          <div className="flex-1">
            <TextField
              label="Save this outline as a template"
              hint="Titles and summaries only, never manuscript text. Start a new novel from it in the Library."
              value={name}
              maxLength={120}
              error={error ?? undefined}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </div>
          <Button type="submit" variant="secondary">
            Save template
          </Button>
          <label className="flex basis-full items-start gap-2 text-control">
            <input
              type="checkbox"
              className="mt-1"
              checked={withSetup}
              onChange={(e) => {
                setWithSetup(e.target.checked);
              }}
            />
            <span>
              Also save this novel&apos;s labels, its own Codex fields and its writing and export
              defaults, for new novels started from it. Codex entries are never copied.
            </span>
          </label>
        </form>
      ) : null}
    </div>
  );
}

// ----- Host ---------------------------------------------------------------------------------

export function PlanDialogs({
  dialog,
  onClose,
}: {
  dialog: PlanDialog | null;
  onClose: () => void;
}) {
  const { structure, numbers } = usePlan();
  const open = dialog !== null;
  let title = "";
  let body: React.ReactNode = null;
  if (dialog?.type === "details") {
    const node = locate(structure, dialog.kind, dialog.id)?.node;
    title = node
      ? `${NOUN[dialog.kind][0]?.toUpperCase() ?? ""}${NOUN[dialog.kind].slice(1)}: ${nodeName(dialog.kind, node, numbers)}`
      : "Details";
    body = <DetailsForm key={dialog.id} kind={dialog.kind} id={dialog.id} onClose={onClose} />;
  } else if (dialog?.type === "move") {
    const node = locate(structure, dialog.kind, dialog.id)?.node;
    title = node ? `Move “${nodeName(dialog.kind, node, numbers)}”` : "Move";
    body = <MoveForm key={dialog.id} kind={dialog.kind} id={dialog.id} onClose={onClose} />;
  } else if (dialog?.type === "labels") {
    title = "Labels";
    body = <LabelsPanel />;
  } else if (dialog?.type === "archive") {
    title = "Archived acts, chapters and scenes";
    body = <ArchivePanel />;
  } else if (dialog?.type === "templates") {
    title = "Outline templates";
    body = <TemplatesPanel onClose={onClose} />;
  } else if (dialog?.type === "outline") {
    title = "Create from outline";
    body = <OutlinePanel onClose={onClose} />;
  } else if (dialog?.type === "import") {
    title = "Import a manuscript file";
    body = <ImportPanel onClose={onClose} />;
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={title}
      wide={dialog?.type !== "move"}
    >
      {body}
    </Dialog>
  );
}
