"use client";

import { useMemo, useState } from "react";
import { TextField } from "@/components/ui/field.tsx";
import { HELP_SECTIONS } from "@/shared/help/guide.generated.ts";
import type { HelpBlock, HelpInline, HelpSection } from "@/shared/help/parse-guide.ts";

// In-app Help (ADR-118, UI-014): the user guide as text, a contents list and a search.
// Everything is rendered as React text; nothing from the guide is ever inserted as HTML.

function Runs({ inline }: { inline: HelpInline[] }) {
  return (
    <>
      {inline.map((run, index) =>
        run.t === "strong" ? (
          <strong key={index}>{run.v}</strong>
        ) : run.t === "em" ? (
          <em key={index}>{run.v}</em>
        ) : run.t === "code" ? (
          <code key={index} className="rounded bg-sunken px-1 text-[0.85em]">
            {run.v}
          </code>
        ) : (
          <span key={index}>{run.v}</span>
        ),
      )}
    </>
  );
}

function Block({ block }: { block: HelpBlock }) {
  if (block.kind === "h") {
    return (
      <h3 className="mt-2 font-semibold">
        <Runs inline={block.inline} />
      </h3>
    );
  }
  if (block.kind === "p") {
    return (
      <p>
        <Runs inline={block.inline} />
      </p>
    );
  }
  if (block.kind === "list") {
    const Tag = block.ordered ? "ol" : "ul";
    return (
      <Tag className={block.ordered ? "list-decimal pl-5" : "list-disc pl-5"}>
        {block.items.map((item, index) => (
          <li key={index}>
            <Runs inline={item} />
          </li>
        ))}
      </Tag>
    );
  }
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Table">
      <table className="w-full text-left text-control">
        <thead>
          <tr className="border-b border-rule">
            {block.head.map((cell, index) => (
              <th key={index} scope="col" className="py-1 pr-3 font-medium">
                <Runs inline={cell} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, r) => (
            <tr key={r} className="border-b border-rule last:border-0">
              {row.map((cell, c) => (
                <td key={c} className="py-1 pr-3 align-top">
                  <Runs inline={cell} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Section({ section }: { section: HelpSection }) {
  return (
    <section aria-labelledby={section.id} className="flex flex-col gap-3">
      <h2 id={section.id} className="scroll-mt-16 text-lg font-semibold">
        {section.title}
      </h2>
      {section.blocks.map((block, index) => (
        <Block key={index} block={block} />
      ))}
    </section>
  );
}

export function HelpView({ sections = HELP_SECTIONS }: { sections?: HelpSection[] }) {
  const [query, setQuery] = useState("");
  const words = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const shown = useMemo(
    () => sections.filter((s) => words.every((word) => s.search.includes(word))),
    [sections, words],
  );
  return (
    <div className="grid gap-8 md:grid-cols-[14rem_1fr]">
      <div className="flex flex-col gap-3 md:sticky md:top-16 md:self-start">
        <TextField
          label="Search help"
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        <nav aria-label="Help contents">
          <ul className="flex flex-col gap-0.5 text-control">
            {shown.map((section) => (
              <li key={section.id}>
                <a
                  href={`#${section.id}`}
                  className="block rounded px-1 py-0.5 text-ink-muted hover:bg-sunken hover:text-ink"
                >
                  {section.title}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>
      <div className="flex max-w-3xl min-w-0 flex-col gap-8 leading-relaxed">
        <p role="status" className="sr-only">
          {words.length > 0
            ? `${String(shown.length)} section${shown.length === 1 ? "" : "s"} found`
            : ""}
        </p>
        {shown.length === 0 ? (
          <p className="text-ink-muted">Nothing in the guide matches “{query.trim()}”.</p>
        ) : (
          shown.map((section) => <Section key={section.id} section={section} />)
        )}
      </div>
    </div>
  );
}
