import { readZip } from "@/server/archive/zip.ts";
import { elements, find, findAll, parseMarkup, type Element } from "@/shared/import/markup.ts";

// The EPUB 3 rules this project's files must keep, checked without outside programs: how the
// ZIP is laid out, XML that is well formed, a package whose manifest, spine and contents
// agree, and pages with only what they may hold. This is not EPUBCheck (the W3C's own tool).

/** Problems in one XML text, strictly: every tag closed in order, quoted unique attributes. */
export function xmlProblems(xml: string): string[] {
  const problems: string[] = [];
  // eslint-disable-next-line no-control-regex -- characters XML forbids
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(xml))
    problems.push("holds a character XML forbids");
  const body = xml.replace(/^<\?xml [^?]*\?>\s*/, "").replace(/<!DOCTYPE html>\s*/, "");
  const stack: string[] = [];
  let roots = 0;
  const entity = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/;
  let at = 0;
  const tag = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[A-Za-z_][\w:.-]*="[^"<]*")*)\s*(\/?)>/y;
  while (at < body.length) {
    const lt = body.indexOf("<", at);
    const text = body.slice(at, lt === -1 ? undefined : lt);
    if (entity.test(text)) problems.push(`bare & near "${text.slice(0, 40)}"`);
    if (stack.length === 0 && text.trim()) problems.push("text outside the root element");
    if (lt === -1) break;
    tag.lastIndex = lt;
    const m = tag.exec(body);
    if (!m) return [...problems, `bad markup near "${body.slice(lt, lt + 60)}"`];
    const [, close, name, attrs, self] = m as unknown as [string, string, string, string, string];
    if (entity.test(attrs)) problems.push(`bare & in <${name}>`);
    const names = [...attrs.matchAll(/\s([\w:.-]+)=/g)].map((a) => a[1]);
    if (new Set(names).size !== names.length) problems.push(`repeated attribute in <${name}>`);
    if (close) {
      if (stack.pop() !== name) return [...problems, `</${name}> closes the wrong element`];
    } else {
      if (stack.length === 0) roots += 1;
      if (!self) stack.push(name);
    }
    at = tag.lastIndex;
  }
  if (stack.length > 0) problems.push(`never closed: ${stack.join(", ")}`);
  if (roots !== 1) problems.push(`${String(roots)} root elements`);
  return problems;
}

const INLINE = new Set(["a", "mark", "s", "u", "em", "strong", "br"]);
const BLOCKS = ["p", "ul", "ol", "blockquote", "aside", "h1", "h2", "h3", "h4", "h5", "h6"];
const CONTENT = new Set(["section", "img", "nav", "li", ...BLOCKS, ...INLINE]);

function walk(el: Element, visit: (el: Element, parent: Element) => void): void {
  for (const child of elements(el)) {
    visit(child, el);
    walk(child, visit);
  }
}

export interface CheckedEpub {
  problems: string[];
  parts: Map<string, Buffer>;
  /** Reading order: each page's file name and text. */
  pages: { file: string; xml: string }[];
  opf: Element;
}

export function checkEpub(file: Buffer): CheckedEpub {
  const problems: string[] = [];
  // OCF: "mimetype" is first, stored, with no extra field, so it sits at a fixed place.
  if (file.readUInt16LE(8) !== 0 || file.readUInt16LE(28) !== 0)
    problems.push("mimetype is compressed or has an extra field");
  if (file.subarray(30, 58).toString("latin1") !== "mimetypeapplication/epub+zip")
    problems.push("mimetype is not first");
  const parts = readZip(file);
  const text = (name: string) => {
    const data = parts.get(name);
    if (!data) problems.push(`missing ${name}`);
    return data?.toString("utf8") ?? "<missing/>";
  };
  const container = parseMarkup(text("META-INF/container.xml"), "xml");
  const opfPath = find(container, "rootfile")?.attrs["full-path"] ?? "";
  for (const name of parts.keys())
    if (/\.(xhtml|opf|ncx|xml)$/.test(name))
      problems.push(...xmlProblems(text(name)).map((problem) => `${name}: ${problem}`));

  const opf = parseMarkup(text(opfPath), "xml");
  const base = opfPath.slice(0, opfPath.lastIndexOf("/") + 1);
  const pkg = find(opf, "package");
  const uid = pkg?.attrs["unique-identifier"];
  if (pkg?.attrs["version"] !== "3.0") problems.push("not version 3.0");
  if (!findAll(opf, "dc:identifier").some((el) => el.attrs["id"] === uid))
    problems.push("no unique identifier");
  for (const name of ["dc:title", "dc:language"])
    if (!find(opf, name)?.children.length) problems.push(`no ${name}`);
  const modified = findAll(opf, "meta").filter((m) => m.attrs["property"] === "dcterms:modified");
  if (modified.length !== 1 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(textIn(modified[0])))
    problems.push("dcterms:modified is missing or badly written");
  const ids = new Set<string>();
  walk(opf, (el) => {
    const id = el.attrs["id"];
    if (id === undefined) return;
    if (ids.has(id)) problems.push(`id ${id} is used twice`);
    ids.add(id);
  });
  for (const meta of findAll(opf, "meta")) {
    const refines = meta.attrs["refines"];
    if (refines && !ids.has(refines.slice(1))) problems.push(`refines ${refines}: no such id`);
  }

  const items = findAll(opf, "item");
  const listed = new Set(items.map((item) => base + (item.attrs["href"] ?? "")));
  for (const name of listed) if (!parts.has(name)) problems.push(`manifest lists missing ${name}`);
  for (const name of parts.keys())
    if (name !== "mimetype" && !name.startsWith("META-INF/") && name !== opfPath)
      if (!listed.has(name)) problems.push(`${name} is not in the manifest`);
  const withProperty = (value: string) =>
    items.filter((item) => item.attrs["properties"]?.split(" ").includes(value));
  if (withProperty("nav").length !== 1) problems.push("needs exactly one contents page");
  if (withProperty("cover-image").length > 1) problems.push("more than one cover image");
  const spineEl = find(opf, "spine");
  if (!items.some((item) => item.attrs["id"] === spineEl?.attrs["toc"])) problems.push("no NCX");
  const spine = findAll(opf, "itemref").map((ref) => {
    const item = items.find((i) => i.attrs["id"] === ref.attrs["idref"]);
    if (!item) problems.push(`spine names unknown ${String(ref.attrs["idref"])}`);
    return item?.attrs["href"] ?? "";
  });
  if (new Set(spine).size !== spine.length) problems.push("a page is in the spine twice");

  const pages = spine.map((href) => ({ file: href, xml: text(base + href) }));
  for (const { file: name, xml } of pages) {
    const root = parseMarkup(xml, "xml");
    const say = (problem: string) => problems.push(`${name}: ${problem}`);
    if (!textIn(find(root, "title"))) say("no title");
    const body = find(root, "body");
    if (!body || elements(body).length === 0) say("empty body");
    else
      walk(body, (el, parent) => {
        if (!CONTENT.has(el.name)) say(`<${el.name}> is not expected`);
        if (el.name === "li" && !["ol", "ul"].includes(parent.name)) say("<li> outside a list");
        if (["ol", "ul"].includes(parent.name) && el.name !== "li") say("a list holds a non-item");
        if (["p", ...INLINE].includes(parent.name) && !INLINE.has(el.name))
          say(`<${el.name}> inside <${parent.name}>`);
        if (el.name === "a" && parent.name === "a") say("a link inside a link");
        if (el.name === "img" && el.attrs["alt"] === undefined) say("a picture without a text");
        if (el.name === "img" && !parts.has(base + (el.attrs["src"] ?? ""))) say("missing picture");
        for (const attr of Object.keys(el.attrs)) if (/^on|^style$/.test(attr)) say(`has ${attr}`);
        const href = el.name === "a" ? el.attrs["href"] : undefined;
        if (href !== undefined && !/^(https?|mailto):/.test(href) && !spine.includes(href))
          say(`links to missing ${href}`);
      });
  }
  // The contents and the older NCX list the same pages, in reading order.
  const nav = parseMarkup(text(base + (withProperty("nav")[0]?.attrs["href"] ?? "")), "xml");
  const toc = findAll(nav, "nav").find((el) => el.attrs["epub:type"] === "toc");
  const links = (toc ? findAll(toc, "a") : []).map((a) => a.attrs["href"] ?? "");
  const places = links.map((href) => spine.indexOf(href));
  if (links.length === 0) problems.push("empty contents");
  if (places.some((place, i) => i > 0 && place <= (places[i - 1] ?? 0)))
    problems.push("contents are out of reading order");
  const ncx = parseMarkup(text(`${base}toc.ncx`), "xml");
  const points = findAll(ncx, "content").map((el) => el.attrs["src"] ?? "");
  if (points.join() !== links.join()) problems.push("NCX and contents differ");
  return { problems, parts, pages, opf };
}

function textIn(el: Element | undefined): string {
  return el ? el.children.map((c) => (typeof c === "string" ? c : textIn(c))).join("") : "";
}
