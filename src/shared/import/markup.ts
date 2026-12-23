// A small XML / HTML reader for imports (ADR-107). It builds an element tree from text and
// nothing else: no DTDs, no external entities, no scripts, no network. Only the five XML
// entities, numeric references and (for HTML) a table of common named entities are decoded.

export interface Element {
  name: string;
  attrs: Record<string, string>;
  children: Node[];
}

export type Node = Element | string;

export class MarkupError extends Error {}

/** Limits that keep a hostile file from using unbounded memory or recursion. */
export const MARKUP_LIMITS = { maxNodes: 2_000_000, maxDepth: 256 };

const HTML_VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

/** Elements whose content is never read as markup (and is dropped by the readers). */
const HTML_RAW = new Set(["script", "style", "textarea", "title", "noscript", "template", "xmp"]);

/** Starting one of these closes an open paragraph (HTML's implied end tags, simplified). */
const HTML_BLOCK = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "div",
  "dl",
  "fieldset",
  "figure",
  "footer",
  "form",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "ul",
]);

const XML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

// Common HTML named entities (punctuation, symbols and Latin-1 letters).
const HTML_ENTITIES: Record<string, string> = {
  ...XML_ENTITIES,
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  shy: "­",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  sbquo: "‚",
  ldquo: "“",
  rdquo: "”",
  bdquo: "„",
  laquo: "«",
  raquo: "»",
  lsaquo: "‹",
  rsaquo: "›",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  sect: "§",
  para: "¶",
  deg: "°",
  dagger: "†",
  Dagger: "‡",
  prime: "′",
  Prime: "″",
  times: "×",
  divide: "÷",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  iexcl: "¡",
  iquest: "¿",
  ordf: "ª",
  ordm: "º",
  szlig: "ß",
  OElig: "Œ",
  oelig: "œ",
  Scaron: "Š",
  scaron: "š",
  Yuml: "Ÿ",
  fnof: "ƒ",
};
// Latin-1 letters: &Agrave; … &yuml; by name.
const LATIN1 =
  "Agrave À Aacute Á Acirc Â Atilde Ã Auml Ä Aring Å AElig Æ Ccedil Ç Egrave È Eacute É Ecirc Ê Euml Ë Igrave Ì Iacute Í Icirc Î Iuml Ï ETH Ð Ntilde Ñ Ograve Ò Oacute Ó Ocirc Ô Otilde Õ Ouml Ö Oslash Ø Ugrave Ù Uacute Ú Ucirc Û Uuml Ü Yacute Ý THORN Þ agrave à aacute á acirc â atilde ã auml ä aring å aelig æ ccedil ç egrave è eacute é ecirc ê euml ë igrave ì iacute í icirc î iuml ï eth ð ntilde ñ ograve ò oacute ó ocirc ô otilde õ ouml ö oslash ø ugrave ù uacute ú ucirc û uuml ü yacute ý thorn þ yuml ÿ".split(
    " ",
  );
for (let i = 0; i + 1 < LATIN1.length; i += 2) {
  HTML_ENTITIES[LATIN1[i] as string] = LATIN1[i + 1] as string;
}

export function decodeEntities(text: string, html: boolean): string {
  if (!text.includes("&")) return text;
  const table = html ? HTML_ENTITIES : XML_ENTITIES;
  return text.replace(
    /&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});?/gi,
    (match, body: string) => {
      if (body.startsWith("#")) {
        const code =
          body[1] === "x" || body[1] === "X"
            ? parseInt(body.slice(2), 16)
            : parseInt(body.slice(1), 10);
        if (
          !Number.isFinite(code) ||
          code === 0 ||
          code > 0x10ffff ||
          (code >= 0xd800 && code <= 0xdfff)
        ) {
          return "�";
        }
        return String.fromCodePoint(code);
      }
      const value = table[body];
      if (value === undefined) return match;
      // Without its semicolon a named entity only counts in HTML (and only for known names).
      return match.endsWith(";") || html ? value : match;
    },
  );
}

function parseAttrs(source: string, html: boolean): Record<string, string> {
  const attrs: Record<string, string> = {};
  const pattern = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (let m = pattern.exec(source); m; m = pattern.exec(source)) {
    const name = html ? (m[1] as string).toLowerCase() : (m[1] as string);
    if (name in attrs) continue;
    attrs[name] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? "", html);
  }
  return attrs;
}

/**
 * Parses markup into a root element named "#root". XML mode is case-sensitive and strict
 * about nothing but structure; HTML mode lowercases names, knows void and raw-text
 * elements and closes paragraphs and list items implicitly. Unmatched end tags are ignored;
 * unclosed elements end with their parent.
 */
export function parseMarkup(source: string, mode: "xml" | "html"): Element {
  const html = mode === "html";
  const root: Element = { name: "#root", attrs: {}, children: [] };
  const stack: Element[] = [root];
  let nodes = 0;
  const current = () => stack[stack.length - 1] as Element;
  const count = () => {
    if (++nodes > MARKUP_LIMITS.maxNodes) throw new MarkupError("The file has too many parts.");
  };
  const pushText = (text: string) => {
    if (text === "") return;
    count();
    const children = current().children;
    const last = children[children.length - 1];
    if (typeof last === "string") children[children.length - 1] = last + text;
    else children.push(text);
  };
  const closeTo = (name: string): boolean => {
    for (let i = stack.length - 1; i > 0; i--) {
      if ((stack[i] as Element).name === name) {
        stack.length = i;
        return true;
      }
    }
    return false;
  };

  let at = 0;
  const length = source.length;
  while (at < length) {
    const lt = source.indexOf("<", at);
    if (lt === -1) {
      pushText(decodeEntities(source.slice(at), html));
      break;
    }
    if (lt > at) pushText(decodeEntities(source.slice(at, lt), html));
    at = lt;
    if (source.startsWith("<!--", at)) {
      const end = source.indexOf("-->", at + 4);
      at = end === -1 ? length : end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", at)) {
      const end = source.indexOf("]]>", at + 9);
      pushText(source.slice(at + 9, end === -1 ? length : end));
      at = end === -1 ? length : end + 3;
      continue;
    }
    if (source.startsWith("<!", at) || source.startsWith("<?", at)) {
      // Doctype (with any internal subset, which is never processed) or processing instruction.
      let depth = 0;
      let i = at + 2;
      for (; i < length; i++) {
        const ch = source[i];
        if (ch === "[") depth++;
        else if (ch === "]") depth--;
        else if (ch === ">" && depth <= 0) break;
      }
      at = i + 1;
      continue;
    }
    const close = source[at + 1] === "/";
    const nameMatch = /^[A-Za-z_][\w:.-]*/.exec(
      source.slice(at + (close ? 2 : 1), at + (close ? 2 : 1) + 128),
    );
    if (!nameMatch) {
      pushText("<");
      at++;
      continue;
    }
    // Find the end of the tag, skipping quoted attribute values.
    let i = at + 1;
    let quote: string | null = null;
    for (; i < length; i++) {
      const ch = source[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === ">") break;
    }
    if (i >= length) {
      pushText(decodeEntities(source.slice(at), html));
      break;
    }
    const inner = source.slice(at + (close ? 2 : 1), i);
    at = i + 1;
    const rawName = nameMatch[0];
    const name = html ? rawName.toLowerCase() : rawName;
    if (close) {
      if (html && name === "p" && !stack.some((e) => e.name === "p")) continue;
      closeTo(name);
      continue;
    }
    const selfClosing = inner.endsWith("/");
    const attrs = parseAttrs(inner.slice(rawName.length, selfClosing ? -1 : undefined), html);
    if (html) {
      if (HTML_BLOCK.has(name) && stack.some((e) => e.name === "p")) {
        // A block start ends an open paragraph (only the innermost run of inline elements).
        for (let k = stack.length - 1; k > 0; k--) {
          const el = stack[k] as Element;
          if (el.name === "p") {
            stack.length = k;
            break;
          }
          if (HTML_BLOCK.has(el.name) || el.name === "li") break;
        }
      }
      if (name === "li") {
        for (let k = stack.length - 1; k > 0; k--) {
          const el = stack[k] as Element;
          if (el.name === "li") {
            stack.length = k;
            break;
          }
          if (el.name === "ul" || el.name === "ol") break;
        }
      }
    }
    if (stack.length > MARKUP_LIMITS.maxDepth)
      throw new MarkupError("The file is nested too deeply.");
    count();
    const element: Element = { name, attrs, children: [] };
    current().children.push(element);
    if (selfClosing || (html && HTML_VOID.has(name))) continue;
    if (html && HTML_RAW.has(name)) {
      // Raw text: everything up to the matching end tag belongs to this element.
      const endTag = new RegExp(`</${name}`, "gi");
      endTag.lastIndex = at;
      const end = endTag.exec(source)?.index ?? -1;
      const stop = end === -1 ? length : end;
      element.children.push(source.slice(at, stop));
      const gt = end === -1 ? length : source.indexOf(">", end);
      at = gt === -1 ? length : gt + 1;
      continue;
    }
    stack.push(element);
  }
  return root;
}

/** Children that are elements, optionally with one name. */
export function elements(parent: Element, name?: string): Element[] {
  return parent.children.filter(
    (child): child is Element =>
      typeof child !== "string" && (name === undefined || child.name === name),
  );
}

/** The first descendant element with this name, depth first. */
export function find(parent: Element, name: string): Element | undefined {
  for (const child of parent.children) {
    if (typeof child === "string") continue;
    if (child.name === name) return child;
    const found = find(child, name);
    if (found) return found;
  }
  return undefined;
}

/** All descendant elements with this name. */
export function findAll(parent: Element, name: string, out: Element[] = []): Element[] {
  for (const child of parent.children) {
    if (typeof child === "string") continue;
    if (child.name === name) out.push(child);
    findAll(child, name, out);
  }
  return out;
}

/** All text below an element. */
export function textOf(node: Node): string {
  return typeof node === "string" ? node : node.children.map(textOf).join("");
}
