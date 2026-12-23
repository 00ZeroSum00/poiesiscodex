"use client";

import { MoreHorizontal, Pin, Plus, Search, Star } from "lucide-react";
import { useEffect, useId, useMemo, useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/components/ui/cn.ts";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextField } from "@/components/ui/field.tsx";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { Menu, MenuItem, MenuLabel } from "@/components/ui/menu.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { useCodex } from "@/features/codex/codex-context.tsx";
import { EntryAvatar, ScopeBadge } from "@/features/codex/codex-ui.tsx";
import { FieldManager } from "@/features/codex/field-manager.tsx";
import {
  CODEX_TYPE_LABEL,
  CODEX_TYPE_PLURAL,
  CODEX_TYPES,
  SNIPPET_STARTER_CATEGORIES,
  type CodexType,
  type EntryDto,
  type EntrySummaryDto,
  type Scope,
  type SnippetDto,
  type SnippetSummaryDto,
  type TagDto,
} from "@/shared/schemas/codex.ts";

// The sidebar's Codex and Snippets tabs (CDX-001/004/005, SNP-001/004): search, filters,
// lists grouped by type, and creation. Opening an item shows it in the panel.

type Show = "active" | "archived" | "trash";
const SHOW_LABEL: Record<Show, string> = {
  active: "",
  archived: "Archived",
  trash: "Trash",
};

function useList(path: string | null): { items: unknown[] | null; error: string | null } {
  const { revision } = useCodex();
  const [state, setState] = useState<{ items: unknown[] | null; error: string | null }>({
    items: null,
    error: null,
  });
  useEffect(() => {
    if (!path) return;
    let live = true;
    const timer = setTimeout(() => {
      apiFetch<unknown[]>(path)
        .then((items) => {
          if (live) setState({ items, error: null });
        })
        .catch((error: unknown) => {
          if (live)
            setState((s) => ({ ...s, error: errorMessage(error, "Couldn't load this list.") }));
        });
    }, 150);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [path, revision]);
  return state;
}

function SearchBox({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="relative flex min-w-0 flex-1 items-center">
      <span className="sr-only">{label}</span>
      <Search
        size={14}
        aria-hidden
        className="pointer-events-none absolute left-2 text-ink-muted"
      />
      <input
        type="search"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
        placeholder={label}
        className="h-8 w-full min-w-0 rounded-[var(--radius-control)] border border-control-rule bg-paper pr-2 pl-7 text-control"
      />
    </label>
  );
}

// ----- Codex --------------------------------------------------------------------------------

type GroupBy = "type" | "category" | "tag";

/** Entries grouped for the list (CDX-017): by type, by category, or by tag (an entry with
 *  several tags appears under each). */
export function groupEntries(
  items: EntrySummaryDto[],
  by: GroupBy,
  tags: TagDto[],
): (readonly [string, EntrySummaryDto[]])[] {
  if (by === "type") {
    return CODEX_TYPES.flatMap((t) => {
      const list = items.filter((item) => item.type === t);
      return list.length ? [[CODEX_TYPE_PLURAL[t], list] as const] : [];
    });
  }
  const map = new Map<string, EntrySummaryDto[]>();
  const add = (key: string, item: EntrySummaryDto) => {
    map.set(key, [...(map.get(key) ?? []), item]);
  };
  const tagName = new Map(tags.map((tag) => [tag.id, tag.name]));
  for (const item of items) {
    if (by === "category") {
      add(item.category || "No category", item);
    } else {
      const names = item.tagIds.flatMap((id) => {
        const name = tagName.get(id);
        return name ? [name] : [];
      });
      if (names.length === 0) add("No tags", item);
      for (const name of names) add(name, item);
    }
  }
  const last = by === "category" ? "No category" : "No tags";
  return [...map.entries()].sort(([a], [b]) =>
    a === last ? 1 : b === last ? -1 : a.localeCompare(b),
  );
}

export function CodexList() {
  const { novelId, openEntry, panel, readOnly } = useCodex();
  const [q, setQ] = useState("");
  const [type, setType] = useState<CodexType | "">("");
  const [show, setShow] = useState<Show>("active");
  const [creating, setCreating] = useState(false);
  const [fields, setFields] = useState(false);
  const params = new URLSearchParams({ show });
  if (q.trim()) params.set("q", q.trim());
  if (type) params.set("type", type);
  const list = useList(`/novels/${novelId}/codex?${params.toString()}`);
  const items = list.items as EntrySummaryDto[] | null;
  const error = list.error;
  const [groupBy, setGroupBy] = useState<GroupBy>("type");
  const tagList = useList(groupBy === "tag" ? "/codex/tags" : null);
  const tags = tagList.items as TagDto[] | null;
  const groups = useMemo(
    () => groupEntries(items ?? [], groupBy, tags ?? []),
    [items, groupBy, tags],
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-1">
        <SearchBox label="Search the Codex" value={q} onChange={setQ} />
        <IconButton
          label="New entry"
          icon={<Plus size={16} aria-hidden />}
          disabled={readOnly}
          onClick={() => {
            setCreating(true);
          }}
        />
        <Menu
          label="Codex options"
          trigger={
            <IconButton label="Codex options" icon={<MoreHorizontal size={16} aria-hidden />} />
          }
        >
          <MenuItem
            opensDialog
            onSelect={() => {
              setFields(true);
            }}
          >
            Custom fields…
          </MenuItem>
          <MenuLabel>Show</MenuLabel>
          {(["active", "archived", "trash"] as const).map((value) => (
            <MenuItem
              key={value}
              onSelect={() => {
                setShow(value);
              }}
            >
              {show === value ? "✓ " : ""}
              {value === "active" ? "Current entries" : SHOW_LABEL[value]}
            </MenuItem>
          ))}
        </Menu>
      </div>
      <div className="grid grid-cols-[2fr_3fr] gap-2 [&_select]:h-8 [&_select]:w-full [&_select]:text-control">
        <SelectField
          label="Type"
          hideLabel
          value={type}
          onChange={(event) => {
            setType(event.target.value as CodexType | "");
          }}
          options={[
            { value: "", label: "All types" },
            ...CODEX_TYPES.map((t) => ({ value: t, label: CODEX_TYPE_PLURAL[t] })),
          ]}
        />
        <SelectField
          label="Group by"
          hideLabel
          value={groupBy}
          onChange={(event) => {
            setGroupBy(event.target.value as GroupBy);
          }}
          options={[
            { value: "type", label: "Grouped by type" },
            { value: "category", label: "Grouped by category" },
            { value: "tag", label: "Grouped by tag" },
          ]}
        />
      </div>
      {show !== "active" ? (
        <p className="text-xs text-ink-muted" role="status">
          Showing: {SHOW_LABEL[show]}.{" "}
          <button
            type="button"
            className="underline"
            onClick={() => {
              setShow("active");
            }}
          >
            Back to current entries
          </button>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      {items === null ? <p className="text-xs text-ink-muted">Loading…</p> : null}
      {items?.length === 0 ? (
        <p className="text-ink-muted">
          {q || type || show !== "active"
            ? "Nothing matches."
            : "No entries yet. Add the characters, places and lore of your story."}
        </p>
      ) : null}
      {groups.map(([groupName, entries]) => (
        <section key={groupName} aria-label={groupName}>
          <h3 className="mb-1 text-label font-semibold tracking-wide text-ink-muted uppercase">
            {groupName}
          </h3>
          <ul className="flex flex-col">
            {entries.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => {
                    openEntry(item.id);
                  }}
                  aria-current={
                    panel?.kind === "entry" && panel.id === item.id ? "true" : undefined
                  }
                  className="flex w-full min-w-0 items-center gap-2 rounded-[var(--radius-control)] px-1.5 py-1 text-left hover:bg-sunken aria-[current=true]:bg-accent-wash"
                >
                  <EntryAvatar
                    type={item.type}
                    thumbnail={item.thumbnail}
                    color={item.color}
                    size={26}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{item.name}</span>
                    {item.aliases.length > 0 ? (
                      <span className="block truncate text-xs text-ink-muted">
                        {item.aliases.join(", ")}
                      </span>
                    ) : null}
                  </span>
                  <ScopeBadge scope={item.scope} />
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      <NewEntryDialog open={creating} onOpenChange={setCreating} />
      <FieldManager open={fields} onOpenChange={setFields} />
    </div>
  );
}

function NewEntryDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { novelId, inSeries, openEntry, changed } = useCodex();
  const [name, setName] = useState("");
  const [type, setType] = useState<CodexType>("character");
  const [scope, setScope] = useState<Scope>("novel");
  const [aliases, setAliases] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const list = aliases
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
      const created = await apiFetch<EntryDto>(`/novels/${novelId}/codex`, {
        method: "POST",
        body: { name, type, scope, ...(list.length ? { aliases: list } : {}) },
      });
      changed();
      openEntry(created.id);
      onOpenChange(false);
      setName("");
      setAliases("");
    } catch (failure) {
      setError(errorMessage(failure, "Couldn't create the entry."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New Codex entry">
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
        <TextField
          label="Name"
          required
          maxLength={200}
          value={name}
          autoFocus
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
        <SelectField
          label="Type"
          value={type}
          onChange={(event) => {
            setType(event.target.value as CodexType);
          }}
          options={CODEX_TYPES.map((t) => ({ value: t, label: CODEX_TYPE_LABEL[t] }))}
        />
        <TextField
          label="Aliases"
          hint="Other names the Codex should recognise, separated by commas."
          value={aliases}
          onChange={(event) => {
            setAliases(event.target.value);
          }}
        />
        {inSeries ? (
          <SelectField
            label="Belongs to"
            value={scope}
            hint="A series entry is shared by every book of the series."
            onChange={(event) => {
              setScope(event.target.value as Scope);
            }}
            options={[
              { value: "novel", label: "This novel only" },
              { value: "series", label: "The whole series" },
            ]}
          />
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!name.trim()}>
            Create entry
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ----- Snippets -----------------------------------------------------------------------------

export function SnippetList() {
  const { novelId, openSnippet, panel, readOnly } = useCodex();
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("");
  const [show, setShow] = useState<Show>("active");
  const [creating, setCreating] = useState(false);
  const params = new URLSearchParams({ show });
  if (q.trim()) params.set("q", q.trim());
  if (category) params.set("category", category);
  const list = useList(`/novels/${novelId}/snippets?${params.toString()}`);
  const items = list.items as SnippetSummaryDto[] | null;
  const error = list.error;
  const categories = useMemo(
    () => [...new Set((items ?? []).map((item) => item.category).filter(Boolean))].sort(),
    [items],
  );
  const pinned = (items ?? []).filter((item) => item.pinned);
  const rest = (items ?? []).filter((item) => !item.pinned);

  const row = (item: SnippetSummaryDto) => (
    <li key={item.id}>
      <button
        type="button"
        onClick={() => {
          openSnippet(item.id);
        }}
        aria-current={panel?.kind === "snippet" && panel.id === item.id ? "true" : undefined}
        className="flex w-full min-w-0 flex-col rounded-[var(--radius-control)] px-1.5 py-1.5 text-left hover:bg-sunken aria-[current=true]:bg-accent-wash"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          {item.starred ? (
            <Star size={13} aria-label="Starred" className="shrink-0 fill-current text-warn" />
          ) : null}
          <span className="min-w-0 flex-1 truncate font-medium">{item.title}</span>
          <ScopeBadge scope={item.scope} />
        </span>
        <span className="truncate text-xs text-ink-muted">
          {item.category ? `${item.category} · ` : ""}
          {item.preview || "Empty"}
        </span>
      </button>
    </li>
  );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-1">
        <SearchBox label="Search musings" value={q} onChange={setQ} />
        <IconButton
          label="New musing"
          icon={<Plus size={16} aria-hidden />}
          disabled={readOnly}
          onClick={() => {
            setCreating(true);
          }}
        />
        <Menu
          label="Musing options"
          trigger={
            <IconButton label="Musing options" icon={<MoreHorizontal size={16} aria-hidden />} />
          }
        >
          <MenuLabel>Show</MenuLabel>
          {(["active", "archived", "trash"] as const).map((value) => (
            <MenuItem
              key={value}
              onSelect={() => {
                setShow(value);
              }}
            >
              {show === value ? "✓ " : ""}
              {value === "active" ? "Current musings" : SHOW_LABEL[value]}
            </MenuItem>
          ))}
        </Menu>
      </div>
      {categories.length > 0 || category ? (
        <SelectField
          label="Category"
          hideLabel
          value={category}
          onChange={(event) => {
            setCategory(event.target.value);
          }}
          options={[
            { value: "", label: "All categories" },
            ...[...new Set([...categories, ...(category ? [category] : [])])].map((c) => ({
              value: c,
              label: c,
            })),
          ]}
        />
      ) : null}
      {show !== "active" ? (
        <p className="text-xs text-ink-muted" role="status">
          Showing: {SHOW_LABEL[show]}.{" "}
          <button
            type="button"
            className="underline"
            onClick={() => {
              setShow("active");
            }}
          >
            Back to current musings
          </button>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      {items === null ? <p className="text-xs text-ink-muted">Loading…</p> : null}
      {items?.length === 0 ? (
        <p className="text-ink-muted">
          {q || category || show !== "active"
            ? "Nothing matches."
            : "No musings yet. Keep notes and fragments here."}
        </p>
      ) : null}
      {pinned.length > 0 ? (
        <section aria-label="Pinned musings">
          <h3 className="mb-1 flex items-center gap-1 text-label font-semibold tracking-wide text-ink-muted uppercase">
            <Pin size={12} aria-hidden /> Pinned
          </h3>
          <ul>{pinned.map(row)}</ul>
        </section>
      ) : null}
      {rest.length > 0 ? (
        <ul className={cn(pinned.length > 0 && "border-t border-rule pt-2")}>{rest.map(row)}</ul>
      ) : null}
      <NewSnippetDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}

function NewSnippetDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { novelId, inSeries, openSnippet, changed } = useCodex();
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("");
  const [scope, setScope] = useState<Scope>("novel");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listId = useId();

  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const created = await apiFetch<SnippetDto>(`/novels/${novelId}/snippets`, {
        method: "POST",
        body: { title, scope, ...(category.trim() ? { category: category.trim() } : {}) },
      });
      changed();
      openSnippet(created.id);
      onOpenChange(false);
      setTitle("");
      setCategory("");
    } catch (failure) {
      setError(errorMessage(failure, "Couldn't create the musing."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New musing">
      <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
        <TextField
          label="Title"
          required
          maxLength={200}
          autoFocus
          value={title}
          onChange={(event) => {
            setTitle(event.target.value);
          }}
        />
        <TextField
          label="Category"
          hint="Optional. Pick a suggestion or type your own."
          list={listId}
          maxLength={60}
          value={category}
          onChange={(event) => {
            setCategory(event.target.value);
          }}
        />
        <datalist id={listId}>
          {SNIPPET_STARTER_CATEGORIES.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        {inSeries ? (
          <SelectField
            label="Belongs to"
            value={scope}
            onChange={(event) => {
              setScope(event.target.value as Scope);
            }}
            options={[
              { value: "novel", label: "This novel only" },
              { value: "series", label: "The whole series" },
            ]}
          />
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          <Button type="submit" variant="primary" busy={busy} disabled={!title.trim()}>
            Create musing
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
