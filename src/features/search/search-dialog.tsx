"use client";

import { FileText, Library, Search, StickyNote } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { Dialog as RadixDialog } from "radix-ui";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { BrandIcon } from "@/components/ui/brand-icon.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/components/ui/cn.ts";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { MeaningResults, useMeaningSearch } from "@/features/search/meaning-search.tsx";
import { Group, Result, TYPE_LABEL } from "@/features/search/search-results.tsx";
import { useOptionalCodex } from "@/features/codex/codex-context.tsx";
import { findable } from "@/shared/review/check-words.ts";
import type { SearchResultDto, SearchScope } from "@/shared/schemas/search.ts";

// Search (PLN-012, UI-009, ADR-073): Ctrl+K (⌘K) anywhere opens one search across scenes,
// Codex, snippets and the library. Results are links and buttons in a list; arrow keys move
// between them. Scene results open Write at the first occurrence of the text.

export const FIND_EVENT = "poiesis:find";
export interface FindDetail {
  sceneId: string;
  text: string;
}

export interface SearchContext {
  novelId?: string;
  novelTitle?: string;
  seriesId?: string | null;
  seriesTitle?: string | null;
}

/** A header button plus the Ctrl+K shortcut; renders the dialog. */
export function SearchLauncher({ context = {} }: { context?: SearchContext }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
    };
  }, []);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true);
        }}
        className="inline-flex h-8 items-center gap-2 rounded-[var(--radius-control)] border border-rule px-2 text-ink-muted hover:bg-sunken hover:text-ink"
        aria-keyshortcuts="Control+K Meta+K"
      >
        <Search size={16} aria-hidden />
        <span className="hidden lg:inline">Search</span>
        <kbd className="hidden rounded border border-rule px-1 font-mono text-label lg:inline">
          Ctrl K
        </kbd>
        <span className="sr-only lg:hidden">Search</span>
      </button>
      {open ? <SearchDialog open={open} onOpenChange={setOpen} context={context} /> : null}
    </>
  );
}

export function SearchDialog({
  open,
  onOpenChange,
  context,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  context: SearchContext;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const codex = useOptionalCodex();
  const inputId = useId();
  const list = useRef<HTMLDivElement>(null);
  const scopes: { value: SearchScope; label: string }[] = [
    ...(context.novelId ? [{ value: "novel" as const, label: "This novel" }] : []),
    ...(context.seriesId ? [{ value: "series" as const, label: "This series" }] : []),
    { value: "library", label: "Whole library" },
  ];
  const [scope, setScope] = useState<SearchScope>(context.novelId ? "novel" : "library");
  const [text, setText] = useState("");
  const [result, setResult] = useState<SearchResultDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const query = text.trim();
  const [byMeaning, setByMeaning] = useState(false);
  const meaning = useMeaningSearch({ query, scope, context });

  useEffect(() => {
    if (byMeaning || query.length < 2) return;
    let live = true;
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: query, scope });
      if (scope === "novel" && context.novelId) params.set("novelId", context.novelId);
      if (scope === "series" && context.seriesId) params.set("seriesId", context.seriesId);
      setLoading(true);
      apiFetch<SearchResultDto>(`/search?${params.toString()}`)
        .then((next) => {
          if (!live) return;
          setResult(next);
          setError(null);
        })
        .catch((failure: unknown) => {
          if (live) setError(errorMessage(failure, "Search failed."));
        })
        .finally(() => {
          if (live) setLoading(false);
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [byMeaning, query, scope, context.novelId, context.seriesId]);

  const close = () => {
    onOpenChange(false);
  };
  const openScene = (novelId: string, sceneId: string, archived: boolean, find = query) => {
    close();
    if (archived) {
      router.push(`/novels/${novelId}/plan`);
      return;
    }
    const writePath = `/novels/${novelId}/write`;
    if (pathname === writePath) {
      window.dispatchEvent(
        new CustomEvent<FindDetail>(FIND_EVENT, { detail: { sceneId, text: find } }),
      );
      return;
    }
    router.push(`${writePath}?${new URLSearchParams({ scene: sceneId, find }).toString()}`);
  };
  const openItem = (kind: "entry" | "snippet", id: string, novelId: string | null) => {
    if (!novelId) return;
    close();
    if (codex && codex.novelId === novelId) {
      if (kind === "entry") codex.openEntry(id);
      else codex.openSnippet(id);
      return;
    }
    router.push(`/novels/${novelId}/plan?${kind === "entry" ? "openEntry" : "openMusing"}=${id}`);
  };
  const go = (href: string) => {
    close();
    router.push(href);
  };

  // Up/Down move between results; Down from the box goes to the first one.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (byMeaning && event.key === "Enter" && event.target === document.getElementById(inputId)) {
      event.preventDefault();
      meaning.run();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...(list.current?.querySelectorAll<HTMLButtonElement>("[data-result]") ?? [])];
    if (items.length === 0) return;
    event.preventDefault();
    const index = items.findIndex((item) => item === document.activeElement);
    const next =
      event.key === "ArrowDown"
        ? items[Math.min(items.length - 1, index + 1)]
        : index <= 0
          ? null
          : items[index - 1];
    if (next) next.focus();
    else document.getElementById(inputId)?.focus();
  };

  const shown = query.length >= 2 ? result : null;
  const total = shown
    ? shown.scenes.length +
      shown.entries.length +
      shown.snippets.length +
      shown.novels.length +
      shown.series.length
    : 0;
  const scopeName =
    scope === "novel"
      ? (context.novelTitle ?? "this novel")
      : scope === "series"
        ? (context.seriesTitle ?? "this series")
        : "your library";

  return (
    <RadixDialog.Root open={open} onOpenChange={onOpenChange}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="fixed inset-0 z-50 bg-scrim" />
        <RadixDialog.Content
          className="fixed top-[10vh] left-1/2 z-50 flex max-h-[80dvh] w-[min(42rem,calc(100vw-2rem))] -translate-x-1/2 flex-col overflow-hidden rounded-[var(--radius-panel)] border border-rule bg-paper shadow-dialog"
          onKeyDown={onKeyDown}
        >
          <RadixDialog.Title className="sr-only">Search</RadixDialog.Title>
          <RadixDialog.Description className="sr-only">
            Search scenes, Codex entries, musings and the library. Use the arrow keys to move
            between results.
          </RadixDialog.Description>
          <div className="flex items-center gap-2 border-b border-rule px-3">
            <Search size={18} aria-hidden className="text-ink-muted" />
            <label htmlFor={inputId} className="sr-only">
              Search {scopeName}
            </label>
            <input
              id={inputId}
              type="search"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              value={text}
              placeholder={byMeaning ? "Describe what you’re looking for…" : `Search ${scopeName}…`}
              maxLength={byMeaning ? 500 : 200}
              onChange={(event) => {
                setText(event.target.value);
              }}
              className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none"
            />
            {byMeaning ? (
              <Button
                variant="primary"
                busy={meaning.busy}
                disabled={query.length < 2}
                onClick={meaning.run}
              >
                Search
              </Button>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-rule px-3 py-2">
            {scopes.length > 1 ? (
              <Choice label="Search in" value={scope} options={scopes} onChange={setScope} />
            ) : null}
            <Choice
              label="Search for"
              value={byMeaning ? "meaning" : "words"}
              options={[
                { value: "words", label: "Exact words" },
                { value: "meaning", label: "By meaning" },
              ]}
              onChange={(next) => {
                setByMeaning(next === "meaning");
              }}
            />
          </div>
          <div ref={list} className="min-h-0 flex-1 overflow-y-auto p-2">
            {byMeaning ? (
              <MeaningResults
                search={meaning}
                scope={scope}
                context={context}
                onSettings={go}
                onOpen={(hit) => {
                  if (hit.kind === "scene") {
                    openScene(hit.novelId ?? "", hit.id, hit.archived, findable(hit.passage));
                  } else openItem(hit.kind, hit.id, hit.novelId);
                }}
              />
            ) : null}
            <p
              hidden={byMeaning}
              role="status"
              aria-live="polite"
              className="px-2 py-1 text-xs text-ink-muted"
            >
              {query.length < 2
                ? "Type at least 2 characters."
                : error
                  ? error
                  : loading && !shown
                    ? "Searching…"
                    : shown
                      ? total === 0
                        ? `Nothing found for “${query}”.`
                        : `${String(total)} ${total === 1 ? "result" : "results"}${shown.more.length > 0 ? " (showing the first of each kind)" : ""}`
                      : ""}
            </p>
            {shown && !byMeaning ? (
              <>
                <Group title="Scenes" more={shown.more.includes("scenes")}>
                  {shown.scenes.map((hit) => (
                    <Result
                      key={hit.id}
                      icon={<FileText size={16} aria-hidden />}
                      onSelect={() => {
                        openScene(hit.novelId, hit.id, hit.archived);
                      }}
                      title={hit.title}
                      meta={[
                        scope === "novel" ? null : hit.novelTitle,
                        hit.where,
                        hit.field === "prose"
                          ? `${String(hit.occurrences)} in text`
                          : hit.field === "title"
                            ? "in title"
                            : "in summary",
                      ]}
                      badge={hit.archived ? "Archived" : null}
                      excerpt={hit.excerpt}
                    />
                  ))}
                </Group>
                <Group title="Codex" more={shown.more.includes("entries")}>
                  {shown.entries.map((hit) => (
                    <Result
                      key={hit.id}
                      icon={<BrandIcon name="lore-book" size={20} />}
                      onSelect={() => {
                        openItem("entry", hit.id, hit.novelId);
                      }}
                      title={hit.name}
                      meta={[
                        TYPE_LABEL[hit.type] ?? hit.type,
                        hit.scope === "series" ? `Series: ${hit.ownerTitle}` : hit.ownerTitle,
                      ]}
                      badge={hit.archived ? "Archived" : null}
                      excerpt={hit.excerpt}
                      disabled={!hit.novelId}
                    />
                  ))}
                </Group>
                <Group title="Musings" more={shown.more.includes("snippets")}>
                  {shown.snippets.map((hit) => (
                    <Result
                      key={hit.id}
                      icon={<StickyNote size={16} aria-hidden />}
                      onSelect={() => {
                        openItem("snippet", hit.id, hit.novelId);
                      }}
                      title={hit.title}
                      meta={[hit.scope === "series" ? `Series: ${hit.ownerTitle}` : hit.ownerTitle]}
                      badge={hit.archived ? "Archived" : null}
                      excerpt={hit.excerpt}
                      disabled={!hit.novelId}
                    />
                  ))}
                </Group>
                <Group title="Novels" more={shown.more.includes("novels")}>
                  {shown.novels.map((hit) => (
                    <Result
                      key={hit.id}
                      icon={<BrandIcon name="closed-book" size={20} />}
                      onSelect={() => {
                        go(`/novels/${hit.id}/plan`);
                      }}
                      title={hit.title}
                      meta={[hit.subtitle, hit.seriesTitle ? `Series: ${hit.seriesTitle}` : null]}
                      badge={hit.archived ? "Archived" : null}
                      excerpt={null}
                    />
                  ))}
                </Group>
                <Group title="Series" more={shown.more.includes("series")}>
                  {shown.series.map((hit) => (
                    <Result
                      key={hit.id}
                      icon={<Library size={16} aria-hidden />}
                      onSelect={() => {
                        go(`/series/${hit.id}`);
                      }}
                      title={hit.title}
                      meta={[`${String(hit.books)} ${hit.books === 1 ? "book" : "books"}`]}
                      badge={hit.archived ? "Archived" : null}
                      excerpt={null}
                    />
                  ))}
                </Group>
              </>
            ) : null}
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-1">
      {options.map((item) => (
        <button
          key={item.value}
          type="button"
          role="radio"
          aria-checked={value === item.value}
          onClick={() => {
            onChange(item.value);
          }}
          className={cn(
            "rounded-[var(--radius-control)] px-2 py-1 text-xs",
            value === item.value
              ? "bg-accent-wash text-ink"
              : "text-ink-muted hover:bg-sunken hover:text-ink",
          )}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
