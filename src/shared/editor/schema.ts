import type { JSONContent } from "@tiptap/core";
import { getSchema } from "@tiptap/core";
import { Node as PmNode, type Schema } from "@tiptap/pm/model";
import {
  isAllowedLink,
  isHighlightColor,
  manuscriptExtensions,
  noteExtensions,
} from "@/shared/editor/extensions.ts";

// Document versions, migration and validation (MAN-001, MAN-023). A stored document is
// ProseMirror JSON plus `schemaVersion`. Older versions are upgraded step by step; anything
// that still does not fit the schema is reported as unreadable and never overwritten
// silently (the caller quarantines it, see services/manuscript).

export const SCHEMA_VERSION = 1;

// A type alias (not an interface) so it is assignable to the API's loose object schema.
export type DocJson = {
  type: "doc";
  content?: unknown[];
};

/** For editor APIs: a validated document is valid editor content. */
export function asEditorContent(doc: DocJson): JSONContent {
  return doc as JSONContent;
}

export const EMPTY_DOC: DocJson = { type: "doc", content: [{ type: "paragraph" }] };

let cached: Schema | null = null;
let cachedNote: Schema | null = null;

export function manuscriptSchema(): Schema {
  cached ??= getSchema(manuscriptExtensions());
  return cached;
}

export function noteSchema(): Schema {
  cachedNote ??= getSchema(noteExtensions());
  return cachedNote;
}

/** Upgrades steps, keyed by the version they upgrade *from*. Version 1 is the first. */
const MIGRATIONS: Record<number, (doc: unknown) => unknown> = {};

export type DocCheck =
  { ok: true; doc: DocJson; migrated: boolean } | { ok: false; reason: string };

/** Upgrades `doc` from `fromVersion` to SCHEMA_VERSION and checks it against the schema. */
export function readDoc(doc: unknown, fromVersion: number): DocCheck {
  if (!Number.isInteger(fromVersion) || fromVersion < 1 || fromVersion > SCHEMA_VERSION) {
    return { ok: false, reason: `unknown schema version ${String(fromVersion)}` };
  }
  let current = doc;
  for (let version = fromVersion; version < SCHEMA_VERSION; version++) {
    const step = MIGRATIONS[version];
    if (!step) return { ok: false, reason: `no upgrade from version ${String(version)}` };
    try {
      current = step(current);
    } catch (error) {
      return { ok: false, reason: error instanceof Error ? error.message : "upgrade failed" };
    }
  }
  const checked = checkDoc(current);
  return checked.ok ? { ...checked, migrated: fromVersion !== SCHEMA_VERSION } : checked;
}

export type CheckResult = { ok: true; doc: DocJson } | { ok: false; reason: string };

/** Validates a current-version manuscript document. Unknown nodes, marks or bad nesting fail. */
export function checkDoc(doc: unknown): CheckResult {
  return checkWith(manuscriptSchema(), doc);
}

/** Validates a note (descriptions, research, snippets): no beats or sections. */
export function checkNote(doc: unknown): CheckResult {
  return checkWith(noteSchema(), doc);
}

function checkWith(schema: Schema, doc: unknown): CheckResult {
  if (typeof doc !== "object" || doc === null || (doc as { type?: unknown }).type !== "doc") {
    return { ok: false, reason: "not a document" };
  }
  try {
    // A document with no blocks is stored as one empty paragraph (what the editor shows).
    const content = (doc as { content?: unknown }).content;
    const input = Array.isArray(content) && content.length > 0 ? doc : EMPTY_DOC;
    const node = PmNode.fromJSON(schema, input);
    node.check();
    const found = { badLink: false, badColor: false };
    node.descendants((child) => {
      for (const mark of child.marks) {
        const href: unknown = mark.attrs.href;
        if (mark.type.name === "link" && !isAllowedLink(typeof href === "string" ? href : "")) {
          found.badLink = true;
        }
        const color: unknown = mark.attrs.color;
        if (mark.type.name === "highlight" && color !== null && !isHighlightColor(color)) {
          found.badColor = true;
        }
      }
      return !found.badLink && !found.badColor;
    });
    if (found.badLink) return { ok: false, reason: "link to a disallowed address" };
    if (found.badColor) return { ok: false, reason: "highlight colour outside the palette" };
    return { ok: true, doc: node.toJSON() as DocJson };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "invalid document" };
  }
}

/** The top-level blocks of a document (for splitting a scene at a block boundary). */
export function topLevelBlocks(doc: DocJson): unknown[] {
  return Array.isArray(doc.content) ? doc.content : [];
}
