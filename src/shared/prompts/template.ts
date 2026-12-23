// Prompt template language (ADR-088, PRM-002/003). A deliberately small language parsed into
// an AST; nothing in a template can run code, read files or reach the network.
//
//   {{variable}}            a whitelisted value (`scene.title`, `prose.before`, `input.tone` …)
//   {{#if variable}} … {{else}} … {{/if}}
//   {{#unless variable}} … {{/unless}}
//   {{> component-slug}}    include a component or persona of the same or a wider scope
//   \{{                     a literal "{{"
//
// Story data (prose, Codex, outline, snippets, selection) is never pasted raw: the renderer
// wraps each block in labelled delimiters and neutralises delimiter-like text inside it, so a
// manuscript cannot pretend to be an instruction.

export const TEMPLATE_MAX_CHARS = 20_000;
export const RENDER_MAX_CHARS = 200_000;
export const INCLUDE_MAX_DEPTH = 5;

export type TemplateNode =
  | { type: "text"; value: string }
  | { type: "var"; name: string; at: number }
  | {
      type: "if";
      name: string;
      negate: boolean;
      then: TemplateNode[];
      else: TemplateNode[];
      at: number;
    }
  | { type: "include"; slug: string; at: number };

export interface TemplateIssue {
  message: string;
  /** Line and column (1-based) in the template, when known. */
  line: number;
  column: number;
}

export class TemplateError extends Error {
  readonly issues: TemplateIssue[];
  constructor(issues: TemplateIssue[]) {
    super(issues.map((issue) => issue.message).join(" "));
    this.issues = issues;
  }
}

const NAME = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?$/;
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

function position(source: string, at: number): { line: number; column: number } {
  let line = 1;
  let column = 1;
  for (let i = 0; i < at && i < source.length; i++) {
    if (source[i] === "\n") {
      line++;
      column = 1;
    } else column++;
  }
  return { line, column };
}

function issue(source: string, at: number, message: string): TemplateIssue {
  return { message, ...position(source, at) };
}

/** Parses a template. Throws TemplateError listing every syntax problem found. */
/**
 * Older names that still work in saved prompts (ADR-136): “{{snippets}}” is read as
 * “{{musings}}”, so prompts written before 1.1.0 keep working.
 */
const ALIASES: Readonly<Record<string, string>> = { snippets: "musings" };

/** The current name for a variable or condition. */
export function canonicalName(name: string): string {
  return ALIASES[name] ?? name;
}

export function parseTemplate(source: string): TemplateNode[] {
  const issues: TemplateIssue[] = [];
  if (source.length > TEMPLATE_MAX_CHARS) {
    throw new TemplateError([
      {
        message: `A template can be at most ${String(TEMPLATE_MAX_CHARS)} characters.`,
        line: 1,
        column: 1,
      },
    ]);
  }
  interface Frame {
    node: Extract<TemplateNode, { type: "if" }> | null;
    inElse: boolean;
    list: TemplateNode[];
  }
  const root: TemplateNode[] = [];
  const stack: Frame[] = [{ node: null, inElse: false, list: root }];
  const top = () => stack[stack.length - 1] as Frame;
  const push = (node: TemplateNode) => {
    const frame = top();
    const list = frame.node ? (frame.inElse ? frame.node.else : frame.node.then) : frame.list;
    const last = list[list.length - 1];
    if (node.type === "text" && last?.type === "text") last.value += node.value;
    else list.push(node);
  };

  let i = 0;
  while (i < source.length) {
    const open = source.indexOf("{{", i);
    if (open === -1) {
      push({ type: "text", value: source.slice(i) });
      break;
    }
    if (open > 0 && source[open - 1] === "\\") {
      push({ type: "text", value: source.slice(i, open - 1) + "{{" });
      i = open + 2;
      continue;
    }
    if (open > i) push({ type: "text", value: source.slice(i, open) });
    const close = source.indexOf("}}", open + 2);
    if (close === -1) {
      issues.push(issue(source, open, "A “{{” is never closed with “}}”."));
      break;
    }
    const tag = source.slice(open + 2, close).trim();
    i = close + 2;
    if (tag.startsWith("#if ") || tag.startsWith("#unless ")) {
      const negate = tag.startsWith("#unless ");
      const name = tag.slice(negate ? 8 : 4).trim();
      if (!NAME.test(name)) issues.push(issue(source, open, `“${name}” is not a valid name.`));
      const node: Extract<TemplateNode, { type: "if" }> = {
        type: "if",
        name: canonicalName(name),
        negate,
        then: [],
        else: [],
        at: open,
      };
      push(node);
      stack.push({ node, inElse: false, list: [] });
    } else if (tag === "else") {
      const frame = top();
      if (!frame.node || frame.inElse)
        issues.push(issue(source, open, "“{{else}}” without an open “{{#if}}”."));
      else frame.inElse = true;
    } else if (tag === "/if" || tag === "/unless") {
      const frame = top();
      const expected = frame.node?.negate ? "/unless" : "/if";
      if (!frame.node) issues.push(issue(source, open, `“{{${tag}}}” has nothing to close.`));
      else if (tag !== expected)
        issues.push(issue(source, open, `“{{${tag}}}” closes a “{{#${expected.slice(1)}}}”.`));
      else stack.pop();
    } else if (tag.startsWith(">")) {
      const slug = tag.slice(1).trim();
      if (!SLUG.test(slug))
        issues.push(issue(source, open, `“${slug}” is not a valid component name.`));
      push({ type: "include", slug, at: open });
    } else if (NAME.test(tag)) {
      push({ type: "var", name: canonicalName(tag), at: open });
    } else {
      issues.push(issue(source, open, `“{{${tag}}}” is not something a template can contain.`));
    }
  }
  for (const frame of stack.slice(1)) {
    if (frame.node) {
      issues.push(
        issue(
          source,
          frame.node.at,
          `“{{#${frame.node.negate ? "unless" : "if"} ${frame.node.name}}}” is never closed.`,
        ),
      );
    }
  }
  if (issues.length > 0) throw new TemplateError(issues);
  return root;
}

function walk(nodes: TemplateNode[], visit: (node: TemplateNode) => void): void {
  for (const node of nodes) {
    visit(node);
    if (node.type === "if") {
      walk(node.then, visit);
      walk(node.else, visit);
    }
  }
}

export interface ValidationContext {
  /** Variables the prompt type offers (without `input.` names). */
  variables: ReadonlySet<string>;
  /** Declared input keys. */
  inputs: ReadonlySet<string>;
  /** Template of a component visible from this prompt, or null when there is none. */
  component: (slug: string) => string | null;
}

/**
 * Checks names, inputs, components, include cycles and depth. Returns every problem found
 * (empty when the template is valid). Component templates are checked with the same rules.
 */
export function validateTemplate(source: string, context: ValidationContext): TemplateIssue[] {
  const issues: TemplateIssue[] = [];
  const parsed = new Map<string, TemplateNode[] | null>();

  const check = (text: string, chain: string[], label: string | null) => {
    let nodes: TemplateNode[];
    try {
      nodes = parseTemplate(text);
    } catch (error) {
      if (error instanceof TemplateError) {
        for (const found of error.issues) {
          issues.push(label ? { ...found, message: `In “${label}”: ${found.message}` } : found);
        }
        return;
      }
      throw error;
    }
    const at = (offset: number, message: string) => {
      const where = label ? { line: 1, column: 1 } : position(text, offset);
      issues.push({ message: label ? `In “${label}”: ${message}` : message, ...where });
    };
    walk(nodes, (node) => {
      if (node.type === "var" || node.type === "if") {
        if (node.name.startsWith("input.")) {
          const key = node.name.slice(6);
          if (!context.inputs.has(key)) at(node.at, `The input “${key}” is not declared.`);
        } else if (!context.variables.has(node.name)) {
          at(node.at, `“${node.name}” is not available in this kind of prompt.`);
        }
      } else if (node.type === "include") {
        if (chain.includes(node.slug)) {
          at(node.at, `“${node.slug}” includes itself (${[...chain, node.slug].join(" → ")}).`);
          return;
        }
        if (chain.length >= INCLUDE_MAX_DEPTH) {
          at(node.at, `Components can be nested at most ${String(INCLUDE_MAX_DEPTH)} deep.`);
          return;
        }
        if (!parsed.has(node.slug)) parsed.set(node.slug, null);
        const body = context.component(node.slug);
        if (body === null) {
          at(node.at, `There is no component or persona called “${node.slug}”.`);
          return;
        }
        check(body, [...chain, node.slug], node.slug);
      }
    });
  };
  check(source, [], null);
  // The same problem reported through several includes once is enough.
  const seen = new Set<string>();
  return issues.filter((found) => {
    const key = `${found.message}@${String(found.line)}:${String(found.column)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A block of story data inserted by a variable. */
export interface DataBlock {
  /** What it is: "prose", "codex entry", "snippet", "outline", "selection" … */
  kind: string;
  /** A short label such as an entry's name; may be empty. */
  label: string;
  text: string;
}

/** A value for a variable: plain text (instructions, names) or story data blocks. */
export type TemplateValue = string | DataBlock[];

export interface RenderEnvironment {
  values: ReadonlyMap<string, TemplateValue>;
  component: (slug: string) => string | null;
}

/** Text that looks like our delimiters is changed so data cannot close or open a block. */
export function neutralise(text: string): string {
  return text.replace(/\[\[/g, "[​[").replace(/\]\]/g, "]​]");
}

function cleanLabel(label: string): string {
  return neutralise(label.replace(/[\r\n“”"]/g, " ").trim()).slice(0, 120);
}

export function formatBlock(block: DataBlock): string {
  const label = block.label ? ` “${cleanLabel(block.label)}”` : "";
  return `[[begin ${block.kind}${label}]]\n${neutralise(block.text.trim())}\n[[end ${block.kind}]]`;
}

function truthy(value: TemplateValue | undefined): boolean {
  if (value === undefined) return false;
  return typeof value === "string" ? value.trim().length > 0 : value.length > 0;
}

/**
 * Renders a validated template. Unknown names render as nothing (validation reports them
 * first). Throws TemplateError if the result is too large or includes nest too deeply.
 */
export function renderTemplate(source: string, env: RenderEnvironment): string {
  let size = 0;
  const out: string[] = [];
  const emit = (text: string) => {
    size += text.length;
    if (size > RENDER_MAX_CHARS) {
      throw new TemplateError([
        {
          message: `The assembled prompt would be over ${String(RENDER_MAX_CHARS)} characters.`,
          line: 1,
          column: 1,
        },
      ]);
    }
    out.push(text);
  };
  const run = (nodes: TemplateNode[], depth: number, chain: string[]) => {
    for (const node of nodes) {
      if (node.type === "text") emit(node.value);
      else if (node.type === "var") {
        const value = env.values.get(node.name);
        if (value === undefined) continue;
        emit(typeof value === "string" ? value : value.map(formatBlock).join("\n\n"));
      } else if (node.type === "if") {
        const condition = truthy(env.values.get(node.name)) !== node.negate;
        run(condition ? node.then : node.else, depth, chain);
      } else {
        const body = env.component(node.slug);
        if (body === null || chain.includes(node.slug) || depth >= INCLUDE_MAX_DEPTH) {
          throw new TemplateError([
            {
              message: `The component “${node.slug}” cannot be included here.`,
              line: 1,
              column: 1,
            },
          ]);
        }
        run(parseTemplate(body), depth + 1, [...chain, node.slug]);
      }
    }
  };
  run(parseTemplate(source), 0, []);
  // Tidy blank runs left by empty conditionals; keep the text otherwise exact.
  return out
    .join("")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Names a template uses (variables and conditions), for showing what it needs. */
export function usedNames(source: string): string[] {
  const names = new Set<string>();
  try {
    walk(parseTemplate(source), (node) => {
      if (node.type === "var" || node.type === "if") names.add(node.name);
    });
  } catch {
    // An invalid template uses nothing yet.
  }
  return [...names].sort();
}

/** Variables a template inserts as content (not just tests), following its includes. */
export function insertedNames(
  source: string,
  component: (slug: string) => string | null,
): Set<string> {
  const names = new Set<string>();
  const visit = (text: string, chain: string[]) => {
    let nodes: TemplateNode[];
    try {
      nodes = parseTemplate(text);
    } catch {
      return;
    }
    walk(nodes, (node) => {
      if (node.type === "var") names.add(node.name);
      else if (
        node.type === "include" &&
        !chain.includes(node.slug) &&
        chain.length < INCLUDE_MAX_DEPTH
      ) {
        const body = component(node.slug);
        if (body !== null) visit(body, [...chain, node.slug]);
      }
    });
  };
  visit(source, []);
  return names;
}
