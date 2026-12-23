import "server-only";
import { createZip } from "@/server/archive/zip.ts";
import { included, type ProseOptions } from "@/shared/text/word-count.ts";

// Word (.docx) export (IO-002, ADR-072). WordprocessingML written by hand into the in-house
// ZIP: a title page, act and chapter headings, scenes separated by a centred divider, and
// the manuscript's formatting (bold, italic, underline, strike, highlights, links, lists,
// quotes, in-scene headings). Beats and excluded sections follow the same rules as Markdown.

interface JsonNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type?: string; attrs?: Record<string, unknown> }[];
  content?: JsonNode[];
}

export interface DocxScene {
  title: string;
  summary: string;
  doc: unknown;
}
export interface DocxChapter {
  title: string;
  subtitle: string;
  scenes: DocxScene[];
}
export interface DocxAct {
  title: string;
  chapters: DocxChapter[];
}
export interface DocxMeta {
  /** Empty for a part of the novel: then there is no title page. */
  title: string;
  subtitle: string;
  author: string;
  language: string;
}
export interface DocxOptions {
  includeBeats: boolean;
  includeExcludedSections: boolean;
  actTitles: boolean;
  chapterSubtitles: boolean;
  sceneSummaries: boolean;
}

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const HYPERLINK = `${R}/hyperlink`;

/** Escapes text for XML and drops characters XML 1.0 cannot hold. */
export function xmlText(value: string): string {
  return (
    value
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, "")
      .replace(/[\ud800-\udfff]/g, (char, index: number, all: string) => {
        const code = char.charCodeAt(0);
        const next = all.charCodeAt(index + 1);
        const previous = all.charCodeAt(index - 1);
        const paired =
          (code < 0xdc00 && next >= 0xdc00 && next <= 0xdfff) ||
          (code >= 0xdc00 && previous >= 0xd800 && previous < 0xdc00);
        return paired ? char : "";
      })
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
  );
}

/** Word's own highlight colours closest to the label palette (ADR-075). */
const HIGHLIGHT: Record<string, string> = {
  madder: "red",
  ochre: "yellow",
  moss: "green",
  verdigris: "cyan",
  indigo: "blue",
  plum: "magenta",
  slate: "lightGray",
  rust: "darkYellow",
  sand: "yellow",
  graphite: "darkGray",
};

class Writer {
  readonly body: string[] = [];
  readonly links: string[] = [];
  /** Ordered lists each need their own numbering instance so they restart at 1. */
  readonly numbers: { abstract: 0 | 1 }[] = [];
  private pageHasContent = false;
  private readonly options: DocxOptions;

  constructor(options: DocxOptions) {
    this.options = options;
  }

  paragraph(style: string, runs: string, extra = ""): void {
    this.body.push(`<w:p><w:pPr><w:pStyle w:val="${style}"/>${extra}</w:pPr>${runs}</w:p>`);
  }

  /** A heading that starts a new page unless the page is still empty. */
  heading(style: string, text: string): void {
    const pageBreak = this.pageHasContent ? "<w:pageBreakBefore/>" : "";
    this.paragraph(style, run(text), pageBreak);
    this.pageHasContent = false;
  }

  content(): void {
    this.pageHasContent = true;
  }

  link(href: string): string {
    this.links.push(href);
    return `rIdLink${String(this.links.length)}`;
  }

  list(ordered: boolean): number {
    this.numbers.push({ abstract: ordered ? 1 : 0 });
    return this.numbers.length;
  }

  private proseOptions(): ProseOptions {
    return {
      purpose: "export",
      includeBeats: this.options.includeBeats,
      includeExcludedSections: this.options.includeExcludedSections,
    };
  }

  inline(nodes: JsonNode[] | undefined): string {
    const out: string[] = [];
    for (const node of nodes ?? []) {
      if (node.type === "hardBreak") {
        out.push("<w:r><w:br/></w:r>");
        continue;
      }
      if (node.type !== "text" || typeof node.text !== "string") continue;
      const marks = node.marks ?? [];
      const props: string[] = [];
      for (const mark of marks) {
        if (mark.type === "bold") props.push("<w:b/>");
        else if (mark.type === "italic") props.push("<w:i/>");
        else if (mark.type === "strike") props.push("<w:strike/>");
        else if (mark.type === "underline") props.push('<w:u w:val="single"/>');
        else if (mark.type === "highlight") {
          const color = typeof mark.attrs?.color === "string" ? mark.attrs.color : "";
          props.push(`<w:highlight w:val="${HIGHLIGHT[color] ?? "yellow"}"/>`);
        }
      }
      const link = marks.find((mark) => mark.type === "link");
      const href = typeof link?.attrs?.href === "string" ? link.attrs.href : "";
      if (href) {
        const id = this.link(href);
        out.push(
          `<w:hyperlink r:id="${id}">${run(node.text, ['<w:rStyle w:val="Hyperlink"/>', ...props])}</w:hyperlink>`,
        );
      } else {
        out.push(run(node.text, props));
      }
    }
    return out.join("");
  }

  blocks(nodes: JsonNode[] | undefined, context: { quote: boolean; level: number }): void {
    for (const node of nodes ?? []) {
      if (!included(node, this.proseOptions())) continue;
      switch (node.type) {
        case "paragraph":
          this.paragraph(context.quote ? "Quote" : "BodyText", this.inline(node.content));
          this.content();
          break;
        case "heading": {
          const level = Number(node.attrs?.level ?? 2);
          this.paragraph(level <= 2 ? "Heading3" : "Heading4", this.inline(node.content));
          this.content();
          break;
        }
        case "blockquote":
          this.blocks(node.content, { ...context, quote: true });
          break;
        case "bulletList":
        case "orderedList": {
          const num = this.list(node.type === "orderedList");
          for (const item of node.content ?? []) this.listItem(item, num, context.level);
          break;
        }
        case "horizontalRule":
          this.paragraph("SceneBreak", run("* * *"));
          break;
        case "sceneBeat": {
          const instruction =
            typeof node.attrs?.instruction === "string" ? node.attrs.instruction : "";
          this.paragraph("Beat", run(`Beat: ${instruction}`));
          this.content();
          break;
        }
        case "manuscriptSection":
          this.blocks(node.content, context);
          break;
        default:
          break;
      }
    }
  }

  private listItem(item: JsonNode, num: number, level: number): void {
    let first = true;
    for (const child of item.content ?? []) {
      if (child.type === "bulletList" || child.type === "orderedList") {
        const nested = this.list(child.type === "orderedList");
        for (const grandchild of child.content ?? []) {
          this.listItem(grandchild, nested, Math.min(level + 1, 8));
        }
        continue;
      }
      if (child.type === "paragraph" || child.type === "heading") {
        const numbering = first
          ? `<w:numPr><w:ilvl w:val="${String(level)}"/><w:numId w:val="${String(num)}"/></w:numPr>`
          : "";
        const indent = first ? "" : `<w:ind w:left="${String(720 * (level + 1))}"/>`;
        this.paragraph("ListParagraph", this.inline(child.content), numbering + indent);
        this.content();
        first = false;
      } else {
        this.blocks([child], { quote: false, level });
      }
    }
  }
}

function run(text: string, props: string[] = []): string {
  const rPr = props.length > 0 ? `<w:rPr>${props.join("")}</w:rPr>` : "";
  return `<w:r>${rPr}<w:t xml:space="preserve">${xmlText(text)}</w:t></w:r>`;
}

function documentXml(writer: Writer): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${writer.body.join("")}` +
    `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>` +
    `<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>` +
    `</w:sectPr></w:body></w:document>`
  );
}

function style(
  id: string,
  name: string,
  paragraph: string,
  runProps: string,
  extra = "",
  type = "paragraph",
): string {
  return (
    `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>${extra}` +
    (paragraph ? `<w:pPr>${paragraph}</w:pPr>` : "") +
    (runProps ? `<w:rPr>${runProps}</w:rPr>` : "") +
    `</w:style>`
  );
}

function stylesXml(language: string): string {
  const centred = '<w:jc w:val="center"/><w:ind w:firstLine="0"/>';
  const basedOnNormal = '<w:basedOn w:val="Normal"/>';
  const next = '<w:next w:val="BodyText"/>';
  const lang = xmlText(language || "en");
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W}">` +
    `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman" w:cs="Times New Roman"/>` +
    `<w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="${lang}"/></w:rPr></w:rPrDefault>` +
    `<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    style("Normal", "Normal", "", "", "<w:qFormat/>") +
    style(
      "BodyText",
      "Body Text",
      '<w:ind w:firstLine="720"/>',
      "",
      basedOnNormal + "<w:qFormat/>",
    ) +
    style(
      "Title",
      "Title",
      `${centred}<w:spacing w:before="2880" w:after="240"/>`,
      '<w:b/><w:sz w:val="56"/>',
      basedOnNormal + next,
    ) +
    style(
      "Subtitle",
      "Subtitle",
      `${centred}<w:spacing w:after="240"/>`,
      '<w:i/><w:sz w:val="32"/>',
      basedOnNormal + next,
    ) +
    style(
      "Author",
      "Author",
      `${centred}<w:spacing w:before="480"/>`,
      '<w:sz w:val="28"/>',
      basedOnNormal + next,
    ) +
    style(
      "Heading1",
      "heading 1",
      `${centred}<w:keepNext/><w:spacing w:before="1440" w:after="480"/><w:outlineLvl w:val="0"/>`,
      '<w:b/><w:sz w:val="40"/>',
      basedOnNormal + next + "<w:qFormat/>",
    ) +
    style(
      "Heading2",
      "heading 2",
      `${centred}<w:keepNext/><w:spacing w:before="960" w:after="360"/><w:outlineLvl w:val="1"/>`,
      '<w:b/><w:sz w:val="32"/>',
      basedOnNormal + next + "<w:qFormat/>",
    ) +
    style(
      "ChapterSubtitle",
      "Chapter Subtitle",
      `${centred}<w:keepNext/><w:spacing w:after="360"/>`,
      '<w:i/><w:sz w:val="26"/>',
      basedOnNormal + next,
    ) +
    style(
      "Heading3",
      "heading 3",
      '<w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="2"/>',
      '<w:b/><w:sz w:val="26"/>',
      basedOnNormal + next + "<w:qFormat/>",
    ) +
    style(
      "Heading4",
      "heading 4",
      '<w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="3"/>',
      "<w:b/><w:i/>",
      basedOnNormal + next + "<w:qFormat/>",
    ) +
    style(
      "Quote",
      "Quote",
      '<w:ind w:left="720" w:right="720" w:firstLine="0"/><w:spacing w:before="120" w:after="120"/>',
      "<w:i/>",
      basedOnNormal,
    ) +
    style("ListParagraph", "List Paragraph", '<w:ind w:firstLine="0"/>', "", basedOnNormal) +
    style(
      "SceneBreak",
      "Scene Break",
      `${centred}<w:spacing w:before="240" w:after="240"/>`,
      "",
      basedOnNormal + next,
    ) +
    style(
      "SceneSummary",
      "Scene Summary",
      '<w:ind w:firstLine="0"/><w:spacing w:after="120"/>',
      '<w:i/><w:color w:val="595959"/>',
      basedOnNormal + next,
    ) +
    style(
      "Beat",
      "Beat",
      '<w:ind w:left="360" w:firstLine="0"/><w:spacing w:before="60" w:after="60"/>',
      '<w:i/><w:color w:val="595959"/>',
      basedOnNormal + next,
    ) +
    style(
      "Hyperlink",
      "Hyperlink",
      "",
      '<w:color w:val="0563C1"/><w:u w:val="single"/>',
      "",
      "character",
    ) +
    `</w:styles>`
  );
}

function numberingXml(numbers: { abstract: 0 | 1 }[]): string {
  const levels = (ordered: boolean) =>
    Array.from({ length: 9 }, (_, level) => {
      const format = ordered ? "decimal" : "bullet";
      const text = ordered ? `%${String(level + 1)}.` : level % 2 === 0 ? "•" : "◦";
      return (
        `<w:lvl w:ilvl="${String(level)}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>` +
        `<w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/>` +
        `<w:pPr><w:ind w:left="${String(720 * (level + 1))}" w:hanging="360"/></w:pPr></w:lvl>`
      );
    }).join("");
  const instances = numbers
    .map(
      (number, index) =>
        `<w:num w:numId="${String(index + 1)}"><w:abstractNumId w:val="${String(number.abstract)}"/>` +
        (number.abstract === 1
          ? '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>'
          : "") +
        `</w:num>`,
    )
    .join("");
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${W}">` +
    `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels(false)}</w:abstractNum>` +
    `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels(true)}</w:abstractNum>` +
    `${instances}</w:numbering>`
  );
}

function relationships(links: string[]): string {
  const base = [
    `<Relationship Id="rIdStyles" Type="${R}/styles" Target="styles.xml"/>`,
    `<Relationship Id="rIdNumbering" Type="${R}/numbering" Target="numbering.xml"/>`,
  ];
  const external = links.map(
    (href, index) =>
      `<Relationship Id="rIdLink${String(index + 1)}" Type="${HYPERLINK}" Target="${xmlText(href)}" TargetMode="External"/>`,
  );
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL}">${[...base, ...external].join("")}</Relationships>`;
}

const CONTENT_TYPES =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
  `<Default Extension="xml" ContentType="application/xml"/>` +
  `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
  `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
  `<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>` +
  `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
  `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
  `</Types>`;

const ROOT_RELS =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL}">` +
  `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/>` +
  `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
  `<Relationship Id="rId3" Type="${R}/extended-properties" Target="docProps/app.xml"/>` +
  `</Relationships>`;

function coreXml(meta: DocxMeta, created: Date): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ` +
    `xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ` +
    `xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${xmlText(meta.title)}</dc:title><dc:creator>${xmlText(meta.author)}</dc:creator>` +
    `<dc:language>${xmlText(meta.language)}</dc:language>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${created.toISOString().replace(/\.\d{3}Z$/, "Z")}</dcterms:created>` +
    `</cp:coreProperties>`
  );
}

const APP_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">` +
  `<Application>PoiesisCodex</Application></Properties>`;

/** The XML parts of the document, before zipping (exposed for tests). */
export function docxParts(
  meta: DocxMeta,
  acts: DocxAct[],
  options: DocxOptions,
  created = new Date(),
): Record<string, string> {
  const writer = new Writer(options);
  if (meta.title) {
    writer.paragraph("Title", run(meta.title));
    if (meta.subtitle) writer.paragraph("Subtitle", run(meta.subtitle));
    if (meta.author) writer.paragraph("Author", run(meta.author));
    writer.content();
  }
  for (const act of acts) {
    if (options.actTitles && act.title) writer.heading("Heading1", act.title);
    for (const chapter of act.chapters) {
      writer.heading("Heading2", chapter.title);
      if (options.chapterSubtitles && chapter.subtitle) {
        writer.paragraph("ChapterSubtitle", run(chapter.subtitle));
      }
      chapter.scenes.forEach((scene, index) => {
        if (index > 0) writer.paragraph("SceneBreak", run("* * *"));
        if (options.sceneSummaries && scene.summary.trim()) {
          writer.paragraph("SceneSummary", run(scene.summary.trim()));
        }
        writer.blocks((scene.doc as JsonNode).content, { quote: false, level: 0 });
      });
    }
  }
  if (writer.body.length === 0) writer.paragraph("BodyText", "");
  return {
    "[Content_Types].xml": CONTENT_TYPES,
    "_rels/.rels": ROOT_RELS,
    "docProps/core.xml": coreXml(meta, created),
    "docProps/app.xml": APP_XML,
    "word/document.xml": documentXml(writer),
    "word/styles.xml": stylesXml(meta.language),
    "word/numbering.xml": numberingXml(writer.numbers),
    "word/_rels/document.xml.rels": relationships(writer.links),
  };
}

/** A complete .docx file. */
export function manuscriptToDocx(
  meta: DocxMeta,
  acts: DocxAct[],
  options: DocxOptions,
  created = new Date(),
): Buffer {
  const parts = docxParts(meta, acts, options, created);
  return createZip(
    Object.entries(parts).map(([name, data]) => ({ name, data })),
    created,
  );
}
