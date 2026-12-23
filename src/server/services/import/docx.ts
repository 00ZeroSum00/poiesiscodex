import "server-only";
import { ZipError, readZip, type ZipLimits } from "@/server/archive/zip.ts";
import {
  ReportBuilder,
  importLink,
  normalizeInlines,
  type Block,
  type ImportDocument,
  type Inline,
  type InlineMark,
} from "@/shared/import/blocks.ts";
import {
  MarkupError,
  elements,
  find,
  parseMarkup,
  textOf,
  type Element,
} from "@/shared/import/markup.ts";

// Word (.docx) reader (ADR-107). Reads only the parts it needs through the strict ZIP reader
// with tighter limits; macros, embedded objects and remote resources are reported, never run
// or fetched. Tracked insertions are kept and deletions left out (as the document reads now).

export const DOCX_LIMITS: ZipLimits = {
  maxFiles: 2_000,
  maxTotalBytes: 200 * 1024 * 1024,
  maxFileBytes: 100 * 1024 * 1024,
};

export class ImportFileError extends Error {}

interface Style {
  name: string;
  basedOn?: string;
  outline?: number;
}

const on = (el: Element | undefined): boolean => {
  if (!el) return false;
  const value = el.attrs["w:val"];
  return value === undefined || !["0", "false", "off", "none"].includes(value.toLowerCase());
};

function child(el: Element | undefined, name: string): Element | undefined {
  return el ? elements(el, name)[0] : undefined;
}

type PartGetter = (path: string) => Buffer | undefined;

function readXml(get: PartGetter, path: string): Element | null {
  const data = get(path);
  if (!data) return null;
  try {
    return parseMarkup(new TextDecoder("utf-8").decode(data), "xml");
  } catch (error) {
    if (error instanceof MarkupError) throw new ImportFileError(error.message);
    throw error;
  }
}

/** Relationship id → target, for a part's .rels file. */
function relationships(
  get: PartGetter,
  relsPath: string,
): Map<string, { target: string; external: boolean; type: string }> {
  const map = new Map<string, { target: string; external: boolean; type: string }>();
  const root = readXml(get, relsPath);
  if (!root) return map;
  for (const rel of findAllNamed(root, "Relationship")) {
    const id = rel.attrs.Id;
    if (!id) continue;
    map.set(id, {
      target: rel.attrs.Target ?? "",
      external: (rel.attrs.TargetMode ?? "") === "External",
      type: rel.attrs.Type ?? "",
    });
  }
  return map;
}

function findAllNamed(parent: Element, name: string, out: Element[] = []): Element[] {
  for (const node of parent.children) {
    if (typeof node === "string") continue;
    if (node.name === name || node.name.endsWith(`:${name}`)) out.push(node);
    findAllNamed(node, name, out);
  }
  return out;
}

/** Resolves a part path relative to a folder inside the package; null if it leaves it. */
function resolvePart(folder: string, target: string): string | null {
  const parts = (target.startsWith("/") ? target.slice(1) : `${folder}${target}`).split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join("/");
}

export function readDocx(bytes: Buffer): ImportDocument {
  const report = new ReportBuilder("docx");
  let files: Map<string, Buffer>;
  try {
    files = readZip(bytes, DOCX_LIMITS);
  } catch (error) {
    if (error instanceof ZipError)
      throw new ImportFileError(`This Word file cannot be read: ${error.message}`);
    throw error;
  }
  // Part names are matched exactly first, then without regard to case (as Word does).
  const byLower = new Map<string, Buffer>();
  for (const [name, data] of files) byLower.set(name.toLowerCase(), data);
  const get: PartGetter = (path) => files.get(path) ?? byLower.get(path.toLowerCase());

  if ([...files.keys()].some((name) => /vbaproject\.bin$/i.test(name))) {
    report.add("macro", "vbaProject.bin");
  }
  const rootRels = relationships(get, "_rels/.rels");
  const main = [...rootRels.values()].find((rel) => rel.type.endsWith("/officeDocument"));
  const docPath = main ? resolvePart("", main.target) : "word/document.xml";
  if (!docPath || !get(docPath))
    throw new ImportFileError("This does not look like a Word document (no document part).");
  const folder = docPath.includes("/") ? docPath.slice(0, docPath.lastIndexOf("/") + 1) : "";
  const relsPath = `${folder}_rels/${docPath.slice(folder.length)}.rels`;
  const rels = relationships(get, relsPath);
  if ([...rels.values()].some((rel) => /vbaProject/i.test(rel.type)))
    report.add("macro", "vbaProject.bin");

  // Styles: heading levels from names ("heading 1", "Title") or outline levels.
  const styles = new Map<string, Style>();
  const stylesRoot = readXml(get, `${folder}styles.xml`);
  if (stylesRoot) {
    for (const style of findAllNamed(stylesRoot, "style")) {
      const id = style.attrs["w:styleId"];
      if (!id) continue;
      const outline = child(child(style, "w:pPr"), "w:outlineLvl")?.attrs["w:val"];
      styles.set(id, {
        name: (child(style, "w:name")?.attrs["w:val"] ?? id).toLowerCase(),
        ...(child(style, "w:basedOn")?.attrs["w:val"]
          ? { basedOn: child(style, "w:basedOn")?.attrs["w:val"] as string }
          : {}),
        ...(outline !== undefined && /^\d$/.test(outline) ? { outline: Number(outline) } : {}),
      });
    }
  }
  const headingLevel = (styleId: string | undefined, depth = 0): number | null => {
    if (!styleId || depth > 10) return null;
    const style = styles.get(styleId);
    const name = style?.name ?? styleId.toLowerCase();
    const named = /^heading\s*([1-9])$/.exec(name);
    if (named) return Number(named[1]);
    if (name === "title") return 0;
    if (style?.outline !== undefined && style.outline < 9) return style.outline + 1;
    return style?.basedOn ? headingLevel(style.basedOn, depth + 1) : null;
  };

  // Numbering: numId + level → bullet or numbered.
  const numbering = new Map<string, Map<number, boolean>>();
  const numberingRoot = readXml(get, `${folder}numbering.xml`);
  if (numberingRoot) {
    const abstracts = new Map<string, Map<number, boolean>>();
    for (const abs of findAllNamed(numberingRoot, "abstractNum")) {
      const levels = new Map<number, boolean>();
      for (const lvl of elements(abs, "w:lvl")) {
        const fmt = child(lvl, "w:numFmt")?.attrs["w:val"] ?? "bullet";
        levels.set(Number(lvl.attrs["w:ilvl"] ?? 0), fmt !== "bullet" && fmt !== "none");
      }
      abstracts.set(abs.attrs["w:abstractNumId"] ?? "", levels);
    }
    for (const num of findAllNamed(numberingRoot, "num")) {
      const abstractId = child(num, "w:abstractNumId")?.attrs["w:val"] ?? "";
      numbering.set(
        num.attrs["w:numId"] ?? "",
        abstracts.get(abstractId) ?? new Map<number, boolean>(),
      );
    }
  }

  const docRoot = readXml(get, docPath);
  const body = docRoot ? find(docRoot, "w:body") : undefined;
  if (!body) throw new ImportFileError("This Word document has no body.");

  let formatting = false;
  const noteFormatting = () => {
    if (!formatting) {
      formatting = true;
      report.add("formatting");
    }
  };

  // ----- Runs ------------------------------------------------------------------------------

  interface ParaState {
    inlines: Inline[];
    pageBreakBefore: boolean;
    pageBreakAfter: boolean;
    fieldDepth: number;
    fieldShowing: boolean[];
  }

  const runMarks = (rPr: Element | undefined): InlineMark[] => {
    const marks: InlineMark[] = [];
    if (!rPr) return marks;
    if (on(child(rPr, "w:b"))) marks.push("bold");
    if (on(child(rPr, "w:i"))) marks.push("italic");
    const u = child(rPr, "w:u");
    if (u && (u.attrs["w:val"] ?? "single") !== "none") marks.push("underline");
    if (on(child(rPr, "w:strike")) || on(child(rPr, "w:dstrike"))) marks.push("strike");
    if (
      child(rPr, "w:color") ||
      child(rPr, "w:sz") ||
      child(rPr, "w:rFonts") ||
      child(rPr, "w:highlight")
    )
      noteFormatting();
    return marks;
  };

  const readRun = (run: Element, state: ParaState, href: string | undefined) => {
    const marks = runMarks(child(run, "w:rPr"));
    for (const node of run.children) {
      if (typeof node === "string") continue;
      const showing = state.fieldShowing.every(Boolean);
      switch (node.name) {
        case "w:t":
          if (showing)
            state.inlines.push(
              href ? { text: textOf(node), marks, href } : { text: textOf(node), marks },
            );
          break;
        case "w:tab":
        case "w:ptab":
          if (showing) state.inlines.push({ text: " ", marks });
          break;
        case "w:noBreakHyphen":
          if (showing) state.inlines.push({ text: "‑", marks });
          break;
        case "w:sym":
          if (showing) state.inlines.push({ text: "�", marks });
          break;
        case "w:br":
        case "w:cr": {
          const type = node.attrs["w:type"];
          if (type === "page") state.pageBreakAfter = true;
          else if (type !== "column" && showing) state.inlines.push({ break: true });
          break;
        }
        case "w:fldChar": {
          const type = node.attrs["w:fldCharType"];
          if (type === "begin") {
            state.fieldShowing.push(false);
            report.add("field");
          } else if (type === "separate") {
            state.fieldShowing[state.fieldShowing.length - 1] = true;
          } else if (type === "end") state.fieldShowing.pop();
          break;
        }
        case "w:drawing":
        case "w:pict": {
          const docPr = find(node, "wp:docPr");
          const isImage =
            find(node, "pic:pic") ?? find(node, "v:imagedata") ?? find(node, "a:blip");
          if (find(node, "w:txbxContent"))
            report.add("text_box", textOf(find(node, "w:txbxContent") as Element));
          else if (isImage) report.add("image", docPr?.attrs.descr || docPr?.attrs.name);
          else report.add("embedded_object", docPr?.attrs.name);
          break;
        }
        case "w:object":
          report.add("embedded_object");
          break;
        case "w:footnoteReference":
        case "w:endnoteReference":
          report.add("footnote");
          break;
        case "w:commentReference":
          report.add("comment");
          break;
        case "w:delText":
        case "w:instrText":
        case "w:rPr":
        case "w:lastRenderedPageBreak":
        case "w:softHyphen":
          break;
        default:
          break;
      }
    }
  };

  const readInline = (parent: Element, state: ParaState, href?: string) => {
    for (const node of parent.children) {
      if (typeof node === "string") continue;
      switch (node.name) {
        case "w:r":
          readRun(node, state, href);
          break;
        case "w:hyperlink": {
          const rel = node.attrs["r:id"] ? rels.get(node.attrs["r:id"]) : undefined;
          const target = rel?.external ? importLink(rel.target) : undefined;
          if (rel?.external && !target) report.add("link", rel.target);
          readInline(node, state, target ?? href);
          break;
        }
        case "w:ins":
          report.add("tracked_change");
          readInline(node, state, href);
          break;
        case "w:del":
        case "w:moveFrom":
          report.add("tracked_change");
          break;
        case "w:moveTo":
          readInline(node, state, href);
          break;
        case "w:fldSimple":
          report.add("field");
          readInline(node, state, href);
          break;
        case "w:smartTag":
        case "w:customXml":
        case "w:sdt":
        case "w:sdtContent":
        case "w:bdo":
        case "w:dir":
          readInline(node, state, href);
          break;
        case "w:commentRangeStart":
          report.add("comment");
          break;
        case "m:oMath":
        case "m:oMathPara":
          report.add("embedded_object", "equation");
          break;
        default:
          break;
      }
    }
  };

  // ----- Paragraphs, lists and tables ------------------------------------------------------

  const out: Block[] = [];
  type ListBlock = Extract<Block, { kind: "list" }>;
  /** Open lists by level while consecutive list paragraphs are read; [0] is the outermost. */
  let listStack: ListBlock[] = [];
  let listNumId: string | null = null;
  const closeLists = () => {
    if (listStack[0]) out.push(listStack[0]);
    listStack = [];
  };

  const paragraph = (p: Element) => {
    const pPr = child(p, "w:pPr");
    const state: ParaState = {
      inlines: [],
      pageBreakBefore: on(child(pPr, "w:pageBreakBefore")),
      pageBreakAfter: false,
      fieldDepth: 0,
      fieldShowing: [],
    };
    readInline(p, state);
    const inlines = normalizeInlines(state.inlines);
    const styleId = child(pPr, "w:pStyle")?.attrs["w:val"];
    const outline = child(pPr, "w:outlineLvl")?.attrs["w:val"];
    const level =
      outline !== undefined && /^\d$/.test(outline) && Number(outline) < 9
        ? Number(outline) + 1
        : headingLevel(styleId);
    const jc = child(pPr, "w:jc")?.attrs["w:val"];
    if (jc && jc !== "left" && jc !== "start" && jc !== "both") noteFormatting();
    const numPr = child(pPr, "w:numPr");
    const numId = child(numPr, "w:numId")?.attrs["w:val"];
    const ilvl = Math.min(8, Number(child(numPr, "w:ilvl")?.attrs["w:val"] ?? 0) || 0);

    if (state.pageBreakBefore) {
      closeLists();
      out.push({ kind: "pageBreak" });
    }
    if (numId && numId !== "0" && level === null && inlines.length > 0) {
      const ordered = numbering.get(numId)?.get(ilvl) ?? false;
      // A different list (another numbering) at the outer level starts a new list.
      if (ilvl === 0 && listStack[0] && listNumId !== numId) closeLists();
      if (listStack.length === 0) listNumId = numId;
      while (listStack.length > ilvl + 1) listStack.pop();
      while (listStack.length < ilvl + 1) {
        const list: ListBlock = { kind: "list", ordered, items: [] };
        const parent = listStack[listStack.length - 1];
        if (parent) {
          // A deeper level nests inside the parent's last item (or a new empty one).
          const last = parent.items[parent.items.length - 1];
          if (last) last.push(list);
          else parent.items.push([list]);
        }
        listStack.push(list);
      }
      (listStack[ilvl] as ListBlock).items.push([{ kind: "paragraph", inlines }]);
    } else {
      closeLists();
      if (inlines.length > 0) {
        if (level !== null) out.push({ kind: "heading", level: Math.min(level, 9), inlines });
        else
          out.push({ kind: "paragraph", inlines, ...(jc === "center" ? { centered: true } : {}) });
      }
    }
    if (state.pageBreakAfter) {
      closeLists();
      out.push({ kind: "pageBreak" });
    }
  };

  const blockContainer = (parent: Element) => {
    for (const node of parent.children) {
      if (typeof node === "string") continue;
      switch (node.name) {
        case "w:p":
          paragraph(node);
          break;
        case "w:tbl":
          closeLists();
          report.add("table");
          for (const cell of findAllNamed(node, "tc")) blockContainer(cell);
          break;
        case "w:sdt":
          blockContainer(child(node, "w:sdtContent") ?? node);
          break;
        case "w:customXml":
        case "w:ins":
        case "w:moveTo":
          blockContainer(node);
          break;
        case "w:del":
        case "w:moveFrom":
          report.add("tracked_change");
          break;
        case "w:altChunk":
          report.add("embedded_object", "embedded document");
          break;
        default:
          break;
      }
    }
  };
  blockContainer(body);
  closeLists();

  // Footnote, comment and media parts that exist but are not imported.
  const keys = [...files.keys()];
  if (
    keys.some((k) => /media\//i.test(k)) &&
    !report.build().unsupported.some((u) => u.kind === "image")
  ) {
    report.add("image", undefined, keys.filter((k) => /media\//i.test(k)).length);
  }
  if (
    [...rels.values()].some(
      (rel) => rel.external && /image|oleObject|attachedTemplate|frame|subDocument/i.test(rel.type),
    )
  ) {
    report.add(
      "remote_resource",
      [...rels.values()].find(
        (rel) =>
          rel.external && /image|oleObject|attachedTemplate|frame|subDocument/i.test(rel.type),
      )?.target,
    );
  }
  return { blocks: out, report: report.build() };
}
