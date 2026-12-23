"use client";

import Link from "next/link";
import {
  ArrowLeftRight,
  ArrowRight,
  History,
  RefreshCw,
  TriangleAlert,
  Trash2,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextField } from "@/components/ui/field.tsx";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { useCodex } from "@/features/codex/codex-context.tsx";
import { EntryAvatar, ScopeBadge } from "@/features/codex/codex-ui.tsx";
import { useEntryChoices } from "@/features/codex/use-codex-data.ts";
import { NoteEditor } from "@/features/codex/note-editor.tsx";
import { numbering } from "@/features/plan/structure-ops.ts";
import { groupMentions, type MentionGroups } from "@/shared/codex/mention-groups.ts";
import type { ChatMentionsDto } from "@/shared/schemas/chat.ts";
import { splitExcerpt } from "@/shared/codex/mentions.ts";
import { EMPTY_DOC, type DocJson } from "@/shared/editor/schema.ts";
import {
  FAMILY_CHOICE_LABEL,
  FAMILY_CHOICE_GROUPS,
  FAMILY_CHOICES,
  FAMILY_WORDS,
  familyChoiceFrom,
  familyCounterpart,
  familyHasWords,
  familyLabel,
  isElderRole,
  storedFamilyRole,
  type FamilyChoice,
  type FamilyWord,
  PROGRESSION_OPERATION_LABEL,
  PROGRESSION_OPERATIONS,
  PROGRESSION_WARNING_TEXT,
  type EntryDto,
  type EntryMentionsDto,
  type EntryRevisionDto,
  type FieldDto,
  type MentionDto,
  type ProgressionDto,
  type ProgressionOperation,
  type RelationDto,
  type ResolvedEntryDto,
} from "@/shared/schemas/codex.ts";
import type { SeriesDto } from "@/shared/schemas/library.ts";
import type { StructureDto } from "@/shared/schemas/structure.ts";
import { proseText } from "@/shared/text/word-count.ts";

// Relations, Mentions, Tracking (story state) and History of a Codex entry.

const docText = (value: unknown) =>
  proseText(value, { purpose: "words" }).replace(/\s+/g, " ").trim();

// ----- Relations (CDX-006) ------------------------------------------------------------------

/** A relation's family role as seen from the entry showing it (P14-06, ADR-130, ADR-138). */
function familyChoiceOf(relation: RelationDto): FamilyChoice {
  return familyChoiceFrom(relation.family, relation.direction === "out");
}

/**
 * The family choices an existing relation can take without swapping who is the elder: the
 * elder side's choices on the source, the younger side's on the target, mutual ones on both.
 */
function familyChoicesFor(relation: RelationDto): FamilyChoice[] {
  return FAMILY_CHOICES.filter((choice) => {
    const { role, younger } = storedFamilyRole(choice);
    return role === "none" || !isElderRole(role) || younger === (relation.direction === "in");
  });
}

const storedRole = (choice: FamilyChoice) => storedFamilyRole(choice).role;

/** The role picker's options (P17-04): “Not family”, then the groups, limited to `allowed`. */
function familyOptions(allowed: readonly FamilyChoice[] = FAMILY_CHOICES) {
  return [
    { value: "none", label: FAMILY_CHOICE_LABEL.none },
    ...FAMILY_CHOICE_GROUPS.flatMap((group) =>
      group.choices
        .filter((choice) => allowed.includes(choice))
        .map((choice) => ({
          value: choice,
          label: FAMILY_CHOICE_LABEL[choice],
          group: group.label,
        })),
    ),
  ];
}

/**
 * The words each side of a family link reads (ADR-138): “Ben is: Son of Ada” and “Ada is:
 * Mother of Ben”. A side whose role has one wording (cousin, engaged) has no choice.
 */
function FamilyWordFields({
  choice,
  name,
  otherName,
  word,
  otherWord,
  onWord,
  onOtherWord,
}: {
  choice: FamilyChoice;
  name: string;
  otherName: string;
  word: FamilyWord;
  otherWord: FamilyWord;
  onWord: (word: FamilyWord) => void;
  onOtherWord: (word: FamilyWord) => void;
}) {
  if (choice === "none") return null;
  const counterpart = familyCounterpart(choice);
  const sides = [
    { choice, who: name, whom: otherName, value: word, set: onWord },
    { choice: counterpart, who: otherName, whom: name, value: otherWord, set: onOtherWord },
  ].filter((side) => familyHasWords(side.choice));
  if (sides.length === 0) return null;
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {sides.map((side) => (
        <SelectField
          key={side.who}
          label={`${side.who} is`}
          value={side.value}
          onChange={(event) => {
            side.set(event.target.value as FamilyWord);
          }}
          options={FAMILY_WORDS.map((value) => ({
            value,
            label: `${familyLabel(side.choice, value)} ${side.whom}`,
          }))}
        />
      ))}
    </div>
  );
}

function FamilyRoleDialog({
  relation,
  entryName,
  onClose,
  onSaved,
}: {
  relation: RelationDto;
  entryName: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const out = relation.direction === "out";
  const [choice, setChoice] = useState<FamilyChoice>(familyChoiceOf(relation));
  const [word, setWord] = useState<FamilyWord>(out ? relation.sourceWord : relation.targetWord);
  const [otherWord, setOtherWord] = useState<FamilyWord>(
    out ? relation.targetWord : relation.sourceWord,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/codex/relations/${relation.id}`, {
        method: "PATCH",
        body: {
          expectedVersion: relation.version,
          family: storedRole(choice),
          // Words belong to family links; leaving the family resets them on the server.
          ...(choice === "none"
            ? {}
            : out
              ? { sourceWord: word, targetWord: otherWord }
              : { sourceWord: otherWord, targetWord: word }),
        },
      });
      onSaved();
    } catch (failure) {
      setError(errorMessage(failure, "Couldn't change the family role."));
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Family role with ${relation.other.name}`}
    >
      <form onSubmit={(event) => void save(event)} className="mt-3 flex flex-col gap-3">
        <SelectField
          label="Family role"
          value={choice}
          onChange={(event) => {
            setChoice(event.target.value as FamilyChoice);
          }}
          options={familyOptions(familyChoicesFor(relation))}
        />
        <FamilyWordFields
          choice={choice}
          name={entryName}
          otherName={relation.other.name}
          word={word}
          otherWord={otherWord}
          onWord={setWord}
          onOtherWord={setOtherWord}
        />
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy}>
            Save role
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function RelationsTab({ entry, editable }: { entry: EntryDto; editable: boolean }) {
  const { novelId, openEntry, closePanel, changed, revision } = useCodex();
  // On a narrow screen the panel is a dialog over the page: close it when going to a World view.
  const leavePanel = () => {
    if (!window.matchMedia("(min-width: 1024px)").matches) closePanel();
  };
  const toast = useToast();
  const choices = useEntryChoices();
  const [relations, setRelations] = useState<RelationDto[] | null>(null);
  const [target, setTarget] = useState("");
  const [kind, setKind] = useState("");
  const [directional, setDirectional] = useState(true);
  const [family, setFamily] = useState<FamilyChoice>("none");
  const [word, setWord] = useState<FamilyWord>("neutral");
  const [otherWord, setOtherWord] = useState<FamilyWord>("neutral");
  const [editingFamily, setEditingFamily] = useState<RelationDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [tick, setTick] = useState(0);
  const load = () => {
    setTick((n) => n + 1);
  };
  useEffect(() => {
    let live = true;
    apiFetch<RelationDto[]>(`/codex/entries/${entry.id}/relations`)
      .then((list) => {
        if (live) setRelations(list);
      })
      .catch((failure: unknown) => {
        if (live) setError(errorMessage(failure, "Couldn't load the relations."));
      });
    return () => {
      live = false;
    };
  }, [entry.id, revision, tick]);

  // A series entry may only relate to series entries (ADR-059); a family link, shown on both
  // entries alike, may also join a series entry to one of its novels' entries.
  const allowed = choices.filter(
    (choice) =>
      choice.id !== entry.id &&
      (entry.scope.kind === "novel" || choice.scope.kind === "series" || family !== "none"),
  );

  const add = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    try {
      await apiFetch(`/codex/entries/${entry.id}/relations`, {
        method: "POST",
        body: {
          targetId: target,
          kind: kind.trim(),
          directional,
          family,
          ...(family === "none" ? {} : { word, otherWord }),
        },
      });
      setTarget("");
      setKind("");
      setFamily("none");
      setWord("neutral");
      setOtherWord("neutral");
      load();
      changed();
    } catch (failure) {
      setError(errorMessage(failure, "Couldn't add the relation."));
    }
  };

  const remove = async (relation: RelationDto) => {
    try {
      await apiFetch(`/codex/relations/${relation.id}`, {
        method: "DELETE",
        body: { expectedVersion: relation.version },
      });
      load();
      changed();
    } catch (failure) {
      toast.show({ title: errorMessage(failure, "Couldn't remove the relation."), tone: "danger" });
      load();
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {relations?.length === 0 ? <p className="text-ink-muted">No relations yet.</p> : null}
      <ul className="flex flex-col gap-1">
        {(relations ?? []).map((relation) => (
          <li
            key={`${relation.id}:${relation.direction}`}
            className="flex items-center gap-2 rounded-[var(--radius-control)] px-1 py-1 hover:bg-sunken"
          >
            <span aria-hidden className="text-ink-muted">
              {relation.directional ? (
                <ArrowRight size={14} className={relation.direction === "in" ? "rotate-180" : ""} />
              ) : (
                <ArrowLeftRight size={14} />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs text-ink-muted">
                {relation.familyLabel !== null
                  ? [relation.familyLabel, relation.kind].filter(Boolean).join(" · ")
                  : `${relation.kind || "Related to"}${
                      relation.directional && relation.direction === "in" ? " (from)" : ""
                    }`}
              </span>
              <button
                type="button"
                className="flex min-w-0 items-center gap-1.5 text-left hover:underline"
                onClick={() => {
                  openEntry(relation.other.id);
                }}
              >
                <EntryAvatar type={relation.other.type} thumbnail={null} color={null} size={20} />
                <span className="truncate">{relation.other.name}</span>
                <ScopeBadge scope={relation.other.scope} />
                {relation.other.archived ? (
                  <span className="text-xs text-ink-muted">(archived)</span>
                ) : null}
              </button>
              {relation.warning ? (
                <span className="mt-0.5 flex items-center gap-1 text-xs text-warn">
                  <TriangleAlert size={12} aria-hidden />
                  {relation.warning}
                </span>
              ) : null}
            </span>
            {editable ? (
              <IconButton
                label={`Family role with ${relation.other.name}`}
                icon={<Users size={14} aria-hidden />}
                onClick={() => {
                  setEditingFamily(relation);
                }}
              />
            ) : null}
            {editable ? (
              <IconButton
                label={`Remove relation with ${relation.other.name}`}
                icon={<Trash2 size={14} aria-hidden />}
                onClick={() => void remove(relation)}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {relations && relations.length > 0 && !entry.archivedAt && !entry.deletedAt ? (
        <Link
          className="self-start text-sm underline"
          href={`/novels/${novelId}/world/graph?entry=${entry.id}`}
          onClick={leavePanel}
        >
          Show in graph
        </Link>
      ) : null}
      {relations?.some((r) => r.family !== "none") && !entry.archivedAt && !entry.deletedAt ? (
        <Link
          className="self-start text-sm underline"
          href={`/novels/${novelId}/world/family?person=${entry.id}`}
          onClick={leavePanel}
        >
          Show family tree
        </Link>
      ) : null}
      {editable ? (
        <form
          onSubmit={(event) => void add(event)}
          className="flex flex-col gap-2 border-t border-rule pt-3"
        >
          <h3 className="font-semibold">Add a relation</h3>
          <SelectField
            label="Entry"
            value={target}
            onChange={(event) => {
              setTarget(event.target.value);
            }}
            options={[
              { value: "", label: "Choose an entry…" },
              ...allowed.map((c) => ({ value: c.id, label: c.name })),
            ]}
          />
          <TextField
            label="Relation"
            placeholder="e.g. sister of, rival, member of"
            maxLength={80}
            value={kind}
            onChange={(event) => {
              setKind(event.target.value);
            }}
          />
          <SelectField
            label="Family role"
            value={family}
            onChange={(event) => {
              setFamily(event.target.value as FamilyChoice);
            }}
            options={familyOptions()}
          />
          <FamilyWordFields
            choice={family}
            name={entry.name}
            otherName={choices.find((c) => c.id === target)?.name ?? "the other entry"}
            word={word}
            otherWord={otherWord}
            onWord={setWord}
            onOtherWord={setOtherWord}
          />
          {family === "none" ? (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={directional}
                onChange={(event) => {
                  setDirectional(event.target.checked);
                }}
              />
              One way (from this entry to the other)
            </label>
          ) : (
            <p className="text-xs text-ink-muted">
              Parents, grandparents, aunts and uncles point to the younger; siblings, cousins and
              partners are mutual.
            </p>
          )}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" disabled={!target}>
              Add relation
            </Button>
          </div>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      {editingFamily ? (
        <FamilyRoleDialog
          relation={editingFamily}
          entryName={entry.name}
          onClose={() => {
            setEditingFamily(null);
            load();
          }}
          onSaved={() => {
            setEditingFamily(null);
            load();
            changed();
          }}
        />
      ) : null}
    </div>
  );
}

// ----- Mentions (CDX-009…012) ---------------------------------------------------------------

export function MentionsTab({ entry }: { entry: EntryDto }) {
  const { novelId, jumpToMention, openSnippet, openEntry, revision, readOnly } = useCodex();
  const [data, setData] = useState<EntryMentionsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    apiFetch<EntryMentionsDto>(`/codex/entries/${entry.id}/mentions`)
      .then((next) => {
        if (live) setData(next);
      })
      .catch((failure: unknown) => {
        if (live) setError(errorMessage(failure, "Couldn't load the mentions."));
      });
    return () => {
      live = false;
    };
  }, [entry.id, revision, tick]);

  // While indexing is pending, look again shortly.
  useEffect(() => {
    if (!data || data.index.pending === 0) return;
    const timer = setTimeout(() => {
      setTick((n) => n + 1);
    }, 3000);
    return () => {
      clearTimeout(timer);
    };
  }, [data]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await apiFetch(`/novels/${novelId}/codex/refresh`, { method: "POST" });
      setTick((n) => n + 1);
    } catch (failure) {
      setError(errorMessage(failure, "Couldn't refresh."));
    } finally {
      setRefreshing(false);
    }
  };

  const open = (mention: MentionDto) => {
    if ((mention.sourceType === "scene" || mention.sourceType === "summary") && mention.sceneId) {
      jumpToMention({
        sceneId: mention.sceneId,
        entryId: entry.id,
        occurrence: mention.sourceType === "scene" ? mention.occurrence : -1,
      });
    } else if (mention.sourceType === "snippet") {
      openSnippet(mention.sourceId);
    } else if (mention.sourceType === "entry") {
      openEntry(mention.sourceId);
    }
  };

  if (error) {
    return (
      <p role="alert" className="text-danger">
        {error}
      </p>
    );
  }
  if (!data) return <p className="text-ink-muted">Loading…</p>;
  const busyRows = data.timeline.filter((row) => row.mentions > 0 || row.referenced);
  const peak = Math.max(1, ...data.timeline.map((row) => row.mentions));
  return (
    <div className="flex flex-col gap-4">
      <dl className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-[var(--radius-control)] bg-sunken p-2">
          <dt className="text-xs text-ink-muted">Mentions</dt>
          <dd className="text-base font-semibold">{data.counts.mentions}</dd>
        </div>
        <div className="rounded-[var(--radius-control)] bg-sunken p-2">
          <dt className="text-xs text-ink-muted">Scenes</dt>
          <dd className="text-base font-semibold">{data.counts.scenes}</dd>
        </div>
        <div className="rounded-[var(--radius-control)] bg-sunken p-2">
          <dt className="text-xs text-ink-muted">References</dt>
          <dd className="text-base font-semibold">{data.counts.references}</dd>
        </div>
      </dl>
      <div className="flex items-center gap-2 text-xs text-ink-muted" role="status">
        <span className="flex-1">
          {data.index.pending > 0
            ? `Updating… ${String(data.index.pending)} text(s) waiting to be checked.`
            : data.index.failed > 0
              ? `${String(data.index.failed)} text(s) couldn't be checked.`
              : "Up to date."}
          {data.index.stale > 0 ? " Some checks are taking unusually long." : ""}
          {data.counts.candidates > 0
            ? ` ${String(data.counts.candidates)} shared name(s) that may mean another entry.`
            : ""}
        </span>
        {readOnly ? null : (
          <Button
            icon={<RefreshCw size={13} aria-hidden />}
            busy={refreshing}
            onClick={() => void refresh()}
          >
            Refresh
          </Button>
        )}
      </div>
      {!entry.trackingEnabled ? (
        <p className="text-xs text-ink-muted">
          Mention detection is off for this entry. Turn it on in Details.
        </p>
      ) : null}
      {busyRows.length > 0 ? (
        <section aria-label="Where it appears">
          <h3 className="mb-1 text-label font-semibold tracking-wide text-ink-muted uppercase">
            Through the story
          </h3>
          <ul className="flex flex-col gap-0.5">
            {busyRows.map((row) => (
              <li key={row.sceneId} className="flex items-center gap-2 text-xs">
                <span className="w-40 shrink-0 truncate" title={row.label}>
                  {row.label}
                </span>
                <span className="h-2 flex-1 rounded-full bg-sunken">
                  <span
                    className="block h-2 rounded-full bg-accent"
                    style={{ width: `${String(Math.round((row.mentions / peak) * 100))}%` }}
                  />
                </span>
                <span className="w-16 shrink-0 text-right text-ink-muted">
                  {row.mentions}
                  {row.referenced ? " · ref." : ""}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-label="Mentions">
        <h3 className="mb-1 text-label font-semibold tracking-wide text-ink-muted uppercase">
          In the text
        </h3>
        {data.mentions.length === 0 ? <p className="text-ink-muted">No mentions found.</p> : null}
        <MentionGroupsView groups={groupMentions(data.mentions)} onOpen={open} />
      </section>
      <ChatMentions key={entry.id} entryId={entry.id} novelId={novelId} />
    </div>
  );
}

/** Your chats that name this entry (WSH-009): apart from the text, and in none of its counts. */
function ChatMentions({ entryId, novelId }: { entryId: string; novelId: string }) {
  const [data, setData] = useState<ChatMentionsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    apiFetch<ChatMentionsDto>(`/novels/${novelId}/codex/${entryId}/chat-mentions`)
      .then((next) => {
        if (live) setData(next);
      })
      .catch((failure: unknown) => {
        if (live) setError(errorMessage(failure, "Couldn't look through your chats."));
      });
    return () => {
      live = false;
    };
  }, [entryId, novelId]);
  return (
    <section aria-label="Chats">
      <h3 className="mb-1 text-label font-semibold tracking-wide text-ink-muted uppercase">
        Chats
      </h3>
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : !data ? (
        <p className="text-ink-muted">Loading…</p>
      ) : !data.enabled ? (
        <p className="text-xs text-ink-muted">
          Your Workshop chats are not looked through. You can switch that on for this novel in{" "}
          <Link href={`/novels/${novelId}/settings`} className="text-accent underline">
            Novel settings
          </Link>
          , under Writing defaults.
        </p>
      ) : data.mentions.length === 0 ? (
        <p className="text-ink-muted">Not named in your chats.</p>
      ) : (
        <>
          <p className="mb-1 text-xs text-ink-muted">
            From your messages and the answers you kept. Not counted above.
            {data.more ? " Only the newest are listed." : ""}
          </p>
          <ul className="flex flex-col gap-0.5">
            {data.mentions.map((mention, i) => {
              const part = splitExcerpt(mention.excerpt);
              return (
                <li key={`${mention.messageId}-${String(i)}`}>
                  <Link
                    href={`/novels/${novelId}/workshop?chat=${mention.threadId}&message=${mention.messageId}${mention.archived ? "&archived=1" : ""}`}
                    className="block rounded-[var(--radius-control)] px-2 py-1.5 hover:bg-sunken"
                  >
                    <span className="block text-xs text-ink-muted">
                      {[
                        mention.threadTitle || "Conversation",
                        mention.from === "you" ? "you" : "answer",
                        new Date(mention.at).toLocaleDateString(),
                        ...(mention.archived ? ["archived"] : []),
                        ...(mention.candidates.length > 0
                          ? [`could be ${mention.candidates.join(" or ")}`]
                          : []),
                      ].join(" · ")}
                    </span>
                    <span className="block font-serif text-control">
                      {part.before}
                      <mark className="rounded-sm bg-accent-wash px-0.5 text-ink">
                        {part.match}
                      </mark>
                      {part.after}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

/** One mention: its excerpt with the match marked; opens Write (or the musing, the entry). */
function MentionButton({
  mention,
  onOpen,
  where,
}: {
  mention: MentionDto;
  onOpen: (mention: MentionDto) => void;
  /** Shown above the excerpt: the source for mentions outside scenes, or “Summary”. */
  where: string | null;
}) {
  const part = splitExcerpt(mention.excerpt);
  const could = mention.candidate
    ? `could be ${mention.candidates.map((c) => c.name).join(" or ")}`
    : "";
  const line = [where, could].filter(Boolean).join(" · ");
  return (
    <button
      type="button"
      onClick={() => {
        onOpen(mention);
      }}
      className="w-full rounded-[var(--radius-control)] px-2 py-1.5 text-left hover:bg-sunken"
    >
      {line ? <span className="block text-xs text-ink-muted">{line}</span> : null}
      <span className="block font-serif text-control">
        {part.before}
        <mark className="rounded-sm bg-accent-wash px-0.5 text-ink">{part.match}</mark>
        {part.after}
      </span>
    </button>
  );
}

/** A heading at a computed level (h4–h6): the Mentions tab nests book, act, chapter, scene. */
function Heading({
  level,
  className,
  children,
}: {
  level: number;
  className: string;
  children: ReactNode;
}) {
  const Tag = `h${String(Math.min(6, Math.max(4, level)))}` as "h4" | "h5" | "h6";
  return <Tag className={className}>{children}</Tag>;
}

/**
 * Mentions grouped Book → Act → Chapter → Scene (P17-05, CDX-022), each scene's excerpts
 * under it; then musings and Codex text. Headings carry the structure for screen readers
 * (h3 is “In the text”; a book level only in a series).
 */
function MentionGroupsView({
  groups,
  onOpen,
}: {
  groups: MentionGroups;
  onOpen: (mention: MentionDto) => void;
}) {
  const small = "text-xs font-semibold text-ink";
  const caps = `${small} tracking-wide text-ink-muted uppercase`;
  return (
    <div className="flex flex-col gap-3">
      {groups.books.map((book, bi) => {
        const base = book.book ? 5 : 4;
        return (
          <div key={book.book?.id ?? `book-${String(bi)}`} className="flex flex-col gap-2">
            {book.book ? (
              <Heading level={4} className="text-sm font-semibold text-ink">
                {book.book.label}
              </Heading>
            ) : null}
            {book.acts.map((act) => (
              <div key={act.act.id} className="flex flex-col gap-1.5">
                <Heading level={base} className={caps}>
                  {act.act.label}
                </Heading>
                {act.chapters.map((chapter) => (
                  <div key={chapter.chapter.id} className="flex flex-col gap-1 pl-2">
                    <Heading level={base + 1} className={small}>
                      {chapter.chapter.label}
                    </Heading>
                    {chapter.scenes.map((scene) => {
                      const title = `${scene.place.scene.label}${scene.place.archived ? " (archived)" : ""}`;
                      return (
                        <div key={scene.place.scene.id} className="flex flex-col pl-2">
                          {base + 2 <= 6 ? (
                            <Heading level={base + 2} className="text-xs text-ink-muted">
                              {title}
                            </Heading>
                          ) : (
                            <p className="text-xs text-ink-muted">{title}</p>
                          )}
                          <ul className="flex flex-col">
                            {scene.mentions.map((mention, i) => (
                              <li
                                key={`${mention.sourceType}-${String(mention.occurrence)}-${String(i)}`}
                              >
                                <MentionButton
                                  mention={mention}
                                  onOpen={onOpen}
                                  where={mention.sourceType === "summary" ? "Summary" : null}
                                />
                              </li>
                            ))}
                          </ul>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            ))}
          </div>
        );
      })}
      {groups.elsewhere.length > 0 ? (
        <div className="flex flex-col gap-1">
          {groups.books.length > 0 ? (
            <Heading level={4} className={caps}>
              Elsewhere
            </Heading>
          ) : null}
          <ul className="flex flex-col">
            {groups.elsewhere.map((mention, i) => (
              <li key={`${mention.sourceId}-${String(i)}`}>
                <MentionButton mention={mention} onOpen={onOpen} where={mention.label} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

// ----- Tracking: progressions and story state (CDX-013…015) ---------------------------------

interface SceneChoice {
  id: string;
  label: string;
}

function sceneChoicesOf(structure: StructureDto, prefix: string): SceneChoice[] {
  const numbers = numbering(structure);
  const out: SceneChoice[] = [];
  for (const act of structure.acts) {
    if (act.archivedAt) continue;
    for (const chapter of act.chapters) {
      if (chapter.archivedAt) continue;
      chapter.scenes.forEach((scene, index) => {
        if (scene.archivedAt) return;
        const chapterLabel =
          chapter.title || `Chapter ${String(numbers.chapters.get(chapter.id) ?? 0)}`;
        out.push({
          id: scene.id,
          label: `${prefix}${chapterLabel} · ${scene.title || `Scene ${String(index + 1)}`}`,
        });
      });
    }
  }
  return out;
}

/**
 * Scenes a story change can start from: this novel's, or for a series entry every book's
 * in reading order (CDX-009), so a change can be anchored in the book where it happens.
 */
function useSceneChoices(entry: EntryDto): SceneChoice[] {
  const { novelId, revision } = useCodex();
  const [scenes, setScenes] = useState<SceneChoice[]>([]);
  const seriesId = entry.scope.kind === "series" ? entry.scope.id : null;
  useEffect(() => {
    let live = true;
    const load = async (): Promise<SceneChoice[]> => {
      if (!seriesId) {
        return sceneChoicesOf(await apiFetch<StructureDto>(`/novels/${novelId}/structure`), "");
      }
      const series = await apiFetch<SeriesDto>(`/series/${seriesId}`);
      const books = series.books
        .filter((book) => book.archivedAt === null || book.id === novelId)
        .sort((a, b) => a.position - b.position);
      const structures = await Promise.all(
        books.map((book) => apiFetch<StructureDto>(`/novels/${book.id}/structure`)),
      );
      return structures.flatMap((structure, i) => {
        const book = books[i];
        return book
          ? sceneChoicesOf(structure, `Book ${String(book.position)}: ${book.title} · `)
          : [];
      });
    };
    load()
      .then((out) => {
        if (live) setScenes(out);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [novelId, seriesId, revision]);
  return scenes;
}

export function TrackingTab({ entry, editable }: { entry: EntryDto; editable: boolean }) {
  const { novelId, changed, revision } = useCodex();
  const toast = useToast();
  const scenes = useSceneChoices(entry);
  const [progressions, setProgressions] = useState<ProgressionDto[] | null>(null);
  const [fields, setFields] = useState<FieldDto[]>([]);
  const [at, setAt] = useState("");
  const [resolved, setResolved] = useState<ResolvedEntryDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [tick, setTick] = useState(0);
  const load = () => {
    setTick((n) => n + 1);
  };
  useEffect(() => {
    let live = true;
    Promise.all([
      apiFetch<ProgressionDto[]>(`/codex/entries/${entry.id}/progressions`),
      apiFetch<FieldDto[]>(`/novels/${novelId}/codex/fields`),
    ])
      .then(([list, fieldList]) => {
        if (!live) return;
        setProgressions(list);
        setFields(fieldList);
      })
      .catch((failure: unknown) => {
        if (live) setError(errorMessage(failure, "Couldn't load the story changes."));
      });
    return () => {
      live = false;
    };
  }, [entry.id, novelId, revision, tick]);

  useEffect(() => {
    if (!at) return;
    let live = true;
    apiFetch<ResolvedEntryDto>(`/codex/entries/${entry.id}/resolve?sceneId=${at}&inclusive=1`)
      .then((next) => {
        if (live) setResolved(next);
      })
      .catch((failure: unknown) => {
        if (live) setError(errorMessage(failure, "Couldn't show the entry at that scene."));
      });
    return () => {
      live = false;
    };
  }, [at, entry.id, progressions]);

  const fieldName = useMemo(() => new Map(fields.map((f) => [f.id, f])), [fields]);
  const describe = (operation: ProgressionOperation, fieldId: string | null, value: unknown) => {
    if (operation !== "field") return docText(value) || "(empty)";
    const field = fieldName.get(fieldId ?? "");
    if (!field) return "(field removed)";
    if (value === null || value === undefined) return `${field.label}: cleared`;
    if (field.kind === "choice")
      return `${field.label}: ${field.options.find((o) => o.id === value)?.label ?? JSON.stringify(value)}`;
    if (field.kind === "rich_text") return `${field.label}: ${docText(value)}`;
    return `${field.label}: ${typeof value === "string" ? value : JSON.stringify(value)}`;
  };

  const archive = async (progression: ProgressionDto) => {
    try {
      await apiFetch(`/codex/progressions/${progression.id}`, {
        method: "PATCH",
        body: { expectedVersion: progression.version, archived: progression.archivedAt === null },
      });
      load();
      changed();
    } catch (failure) {
      toast.show({
        title: errorMessage(failure, "Couldn't change this story change."),
        tone: "danger",
      });
      load();
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-xs text-ink-muted">
        Story changes say how this entry changes from a scene onwards. The entry itself is never
        rewritten: each scene sees only the changes up to it.
      </p>
      <SelectField
        label="See this entry as of"
        value={at}
        onChange={(event) => {
          setAt(event.target.value);
          setResolved(null);
        }}
        options={[
          { value: "", label: "Choose a scene…" },
          ...scenes.map((s) => ({ value: s.id, label: s.label })),
        ]}
      />
      {resolved && at ? (
        <div
          className="rounded-[var(--radius-control)] border border-rule bg-surface p-3"
          role="region"
          aria-label="Entry at this scene"
        >
          <p className="text-xs text-ink-muted">
            {resolved.applied.length} change(s) up to here · {resolved.later.length} later
          </p>
          <p className="mt-1 whitespace-pre-wrap">
            {docText(resolved.description) || "No description."}
          </p>
          {Object.entries(resolved.fields).map(([fieldId, value]) =>
            fieldName.has(fieldId) ? (
              <p key={fieldId} className="text-xs">
                {describe("field", fieldId, value)}
              </p>
            ) : null,
          )}
          {resolved.warnings.length > 0 ? (
            <p className="mt-1 text-xs text-warn">
              {resolved.warnings.length} change(s) left out (see the warnings below).
            </p>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      <section aria-label="Story changes">
        <h3 className="mb-1 text-label font-semibold tracking-wide text-ink-muted uppercase">
          Story changes
        </h3>
        {progressions?.length === 0 ? <p className="text-ink-muted">None yet.</p> : null}
        <ol className="flex flex-col gap-2">
          {(progressions ?? []).map((progression) => (
            <li
              key={progression.id}
              className={`rounded-[var(--radius-control)] border border-rule p-2 ${progression.archivedAt ? "opacity-70" : ""}`}
            >
              <p className="text-xs text-ink-muted">
                From {progression.anchor.label} ·{" "}
                {PROGRESSION_OPERATION_LABEL[progression.operation]}
                {progression.archivedAt ? " · Archived" : ""}
              </p>
              <p className="mt-0.5 line-clamp-3">
                {describe(progression.operation, progression.fieldId, progression.value)}
              </p>
              {progression.note ? (
                <p className="text-xs text-ink-muted">{progression.note}</p>
              ) : null}
              {progression.warning ? (
                <p className="mt-1 text-xs text-warn">
                  {PROGRESSION_WARNING_TEXT[progression.warning]}
                </p>
              ) : null}
              {editable ? (
                <div className="mt-1 flex justify-end">
                  <Button variant="ghost" onClick={() => void archive(progression)}>
                    {progression.archivedAt ? "Restore" : "Archive"}
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      </section>
      {editable ? (
        <NewProgression
          entry={entry}
          scenes={scenes}
          fields={fields.filter(
            (f) =>
              f.archivedAt === null &&
              (f.appliesTo.length === 0 || f.appliesTo.includes(entry.type)) &&
              (entry.scope.kind === "novel" || f.scope.kind === "series"),
          )}
          onCreated={() => {
            load();
            changed();
          }}
        />
      ) : null}
    </div>
  );
}

function NewProgression({
  entry,
  scenes,
  fields,
  onCreated,
}: {
  entry: EntryDto;
  scenes: SceneChoice[];
  fields: FieldDto[];
  onCreated: () => void;
}) {
  const [anchor, setAnchor] = useState("");
  const [operation, setOperation] = useState<ProgressionOperation>("append");
  const [fieldId, setFieldId] = useState("");
  const [doc, setDoc] = useState<DocJson>(EMPTY_DOC);
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const field = fields.find((f) => f.id === fieldId);

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body =
        operation === "field"
          ? {
              anchorSceneId: anchor,
              operation,
              fieldId,
              value: field?.kind === "rich_text" ? doc : value.trim() || null,
              note: note.trim(),
            }
          : { anchorSceneId: anchor, operation, value: doc, note: note.trim() };
      await apiFetch(`/codex/entries/${entry.id}/progressions`, { method: "POST", body });
      setDoc(EMPTY_DOC);
      setValue("");
      setNote("");
      setEditorKey((n) => n + 1);
      onCreated();
    } catch (failure) {
      setError(errorMessage(failure, "Couldn't add the story change."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-2 border-t border-rule pt-3"
    >
      <h3 className="font-semibold">Add a story change</h3>
      <SelectField
        label="From scene"
        value={anchor}
        onChange={(event) => {
          setAnchor(event.target.value);
        }}
        options={[
          { value: "", label: "Choose a scene…" },
          ...scenes.map((s) => ({ value: s.id, label: s.label })),
        ]}
      />
      <SelectField
        label="Change"
        value={operation}
        onChange={(event) => {
          setOperation(event.target.value as ProgressionOperation);
        }}
        options={PROGRESSION_OPERATIONS.filter((op) => op !== "field" || fields.length > 0).map(
          (op) => ({
            value: op,
            label: PROGRESSION_OPERATION_LABEL[op],
          }),
        )}
      />
      {operation === "field" ? (
        <>
          <SelectField
            label="Field"
            value={fieldId}
            onChange={(event) => {
              setFieldId(event.target.value);
              setValue("");
            }}
            options={[
              { value: "", label: "Choose a field…" },
              ...fields.map((f) => ({ value: f.id, label: f.label })),
            ]}
          />
          {field?.kind === "choice" ? (
            <SelectField
              label="New value"
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
              }}
              options={[
                { value: "", label: "— (clear)" },
                ...field.options.map((o) => ({ value: o.id, label: o.label })),
              ]}
            />
          ) : field?.kind === "rich_text" ? (
            <NoteEditor
              key={editorKey}
              initial={EMPTY_DOC}
              label="New value"
              placeholder=""
              editable
              onChange={setDoc}
              toolbar={false}
            />
          ) : field ? (
            <TextField
              label="New value"
              value={value}
              maxLength={500}
              hint={
                field.kind === "entry_ref" ? "Use the entry's own page to link entries." : undefined
              }
              disabled={field.kind === "entry_ref"}
              onChange={(event) => {
                setValue(event.target.value);
              }}
            />
          ) : null}
        </>
      ) : (
        <NoteEditor
          key={editorKey}
          initial={EMPTY_DOC}
          label={operation === "append" ? "Text to add" : "New description"}
          placeholder={
            operation === "append"
              ? "What becomes true from this scene…"
              : "The description from this scene on…"
          }
          editable
          toolbar={false}
          onChange={setDoc}
        />
      )}
      <TextField
        label="Note"
        hint="Optional, for you."
        value={note}
        maxLength={500}
        onChange={(event) => {
          setNote(event.target.value);
        }}
      />
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button
          type="submit"
          variant="primary"
          busy={busy}
          disabled={!anchor || (operation === "field" && (!field || field.kind === "entry_ref"))}
        >
          Add change
        </Button>
      </div>
    </form>
  );
}

// ----- History (CDX-016) --------------------------------------------------------------------

const REASON_LABEL: Record<string, string> = {
  checkpoint: "Checkpoint",
  periodic: "Automatic",
  before_restore: "Before a restore",
  before_destructive: "Before a change",
  before_split: "Before a split",
  quarantine: "Recovered",
  before_ai: "Before AI text",
};

export function EntryHistory({
  open,
  onOpenChange,
  entry,
  readOnly,
  onRestored,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entry: EntryDto;
  readOnly: boolean;
  onRestored: (entry: EntryDto) => void;
}) {
  const toast = useToast();
  const [revisions, setRevisions] = useState<EntryRevisionDto[] | null>(null);
  const [selected, setSelected] = useState<(EntryRevisionDto & { snapshot: EntryDto }) | null>(
    null,
  );
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);

  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    apiFetch<EntryRevisionDto[]>(`/codex/entries/${entry.id}/revisions`)
      .then((list) => {
        if (live) setRevisions(list);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [open, entry.id, tick]);
  const load = () => {
    setTick((n) => n + 1);
  };
  const close = (next: boolean) => {
    if (!next) setSelected(null);
    onOpenChange(next);
  };

  const pick = async (revision: EntryRevisionDto) => {
    setSelected(
      await apiFetch<EntryRevisionDto & { snapshot: EntryDto }>(
        `/codex/entry-revisions/${revision.id}`,
      ),
    );
  };

  const checkpoint = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    try {
      await apiFetch(`/codex/entries/${entry.id}/revisions`, {
        method: "POST",
        body: { label: label.trim() },
      });
      setLabel("");
      load();
    } catch (failure) {
      toast.show({ title: errorMessage(failure, "Couldn't save a checkpoint."), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  const restore = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const next = await apiFetch<EntryDto>(`/codex/entry-revisions/${selected.id}/restore`, {
        method: "POST",
        body: { expectedVersion: entry.version },
      });
      toast.show({
        title: "Earlier version restored",
        description: "The previous state was kept in the history.",
        tone: "ok",
      });
      onRestored(next);
      close(false);
    } catch (failure) {
      toast.show({
        title: errorMessage(failure, "Couldn't restore this version."),
        tone: "danger",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={close} title={`History of “${entry.name}”`} wide>
      <div className="flex flex-col gap-3">
        {readOnly ? null : (
          <form onSubmit={(event) => void checkpoint(event)} className="flex items-end gap-2">
            <div className="flex-1">
              <TextField
                label="Checkpoint name"
                placeholder="Optional"
                maxLength={120}
                value={label}
                onChange={(event) => {
                  setLabel(event.target.value);
                }}
              />
            </div>
            <Button type="submit" icon={<History size={14} aria-hidden />} busy={busy}>
              Save checkpoint
            </Button>
          </form>
        )}
        {revisions?.length === 0 ? (
          <p className="text-ink-muted">No earlier versions yet.</p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-[14rem_1fr]">
          <ul className="flex max-h-72 flex-col gap-0.5 overflow-y-auto" aria-label="Versions">
            {(revisions ?? []).map((revision) => (
              <li key={revision.id}>
                <button
                  type="button"
                  aria-current={selected?.id === revision.id ? "true" : undefined}
                  onClick={() => void pick(revision)}
                  className="w-full rounded-[var(--radius-control)] px-2 py-1 text-left hover:bg-sunken aria-[current=true]:bg-accent-wash"
                >
                  <span className="block text-control">
                    {revision.label || REASON_LABEL[revision.reason] || revision.reason}
                  </span>
                  <span className="block text-xs text-ink-muted">
                    {new Date(revision.createdAt).toLocaleString()}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {selected ? (
            <div className="flex flex-col gap-2 rounded-[var(--radius-control)] border border-rule p-3">
              <p className="font-semibold">{selected.snapshot.name}</p>
              {selected.snapshot.aliases.length ? (
                <p className="text-xs text-ink-muted">
                  Aliases: {selected.snapshot.aliases.join(", ")}
                </p>
              ) : null}
              <p className="max-h-48 overflow-y-auto whitespace-pre-wrap">
                {docText(selected.snapshot.description) || "No description."}
              </p>
              {readOnly ? null : (
                <div className="flex justify-end">
                  <Button variant="primary" busy={busy} onClick={() => void restore()}>
                    Restore this version
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <p className="text-ink-muted">Choose a version to see it.</p>
          )}
        </div>
      </div>
    </Dialog>
  );
}
