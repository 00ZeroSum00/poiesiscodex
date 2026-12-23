import { createZip, type ZipInput } from "@/server/archive/zip.ts";

// Synthetic import fixtures (Phase 11). All names and text are invented for tests.

/** A fixed date keeps built packages byte-identical, so the committed E2E copy can be checked. */
const FIXTURE_DATE = new Date(Date.UTC(2026, 0, 1));

/** The committed copy of the Word fixture used by the browser tests (which cannot build it). */
export const GATE_DOCX_PATH = "tests/fixtures/import/lantern-coast.docx";

const W =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

const esc = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const run = (text: string, props = "") =>
  `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;

export const para = (content: string, pPr = "") =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${content}</w:p>`;

export const heading = (level: number, text: string) =>
  para(run(text), `<w:pStyle w:val="Heading${String(level)}"/>`);

export const listItem = (text: string, numId: number, level = 0) =>
  para(
    run(text),
    `<w:numPr><w:ilvl w:val="${String(level)}"/><w:numId w:val="${String(numId)}"/></w:numPr>`,
  );

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${W}>
  <w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/></w:style>
  <w:style w:type="paragraph" w:styleId="BookTitle"><w:name w:val="Title"/></w:style>
</w:styles>`;

const NUMBERING = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${W}>
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl>
    <w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;

const IMAGE = `<w:r><w:drawing><wp:inline><wp:docPr id="1" name="Picture 1" descr="Lighthouse sketch"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rIdImg"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

/** The main gate fixture: a part with two chapters, scenes, lists, accents and an image. */
export function gateDocxBody(): string {
  return [
    para(run("The Lantern Coast"), '<w:pStyle w:val="BookTitle"/>'),
    heading(1, "Part One: Arrival"),
    heading(2, "Chapter 1 — Élodie"),
    para(
      run("Élodie Marchetti ") +
        run("arrived", "<w:b/>") +
        run(" at the ") +
        run("harbour", "<w:i/>") +
        run(" before dawn."),
    ),
    para(
      run("Søren met her with a lamp.") + `<w:r><w:br/></w:r>` + run("Zoë watched from the steps."),
    ),
    para(run("* * *"), '<w:jc w:val="center"/>'),
    para(run("Later, the list of supplies:")),
    listItem("Rope", 1),
    listItem("Tarred rope", 1, 1),
    listItem("Oil", 1),
    listItem("Light the lamp", 2),
    listItem("Ring the bell", 2),
    para(IMAGE),
    heading(2, "Chapter 2 — Søren"),
    para(
      run("A ") +
        `<w:hyperlink r:id="rIdLink"><w:r><w:t>chart</w:t></w:r></w:hyperlink>` +
        run(" and a ") +
        `<w:hyperlink r:id="rIdBad"><w:r><w:t>bad link</w:t></w:r></w:hyperlink>` +
        run(".") +
        `<w:r><w:footnoteReference w:id="1"/></w:r>`,
    ),
    para(
      run("Kept ") +
        `<w:ins w:id="1" w:author="T"><w:r><w:t>inserted</w:t></w:r></w:ins>` +
        `<w:del w:id="2" w:author="T"><w:r><w:delText>deleted</w:delText></w:r></w:del>` +
        run(" text."),
    ),
    `<w:tbl><w:tr><w:tc>${para(run("Cell one"))}</w:tc><w:tc>${para(run("Cell two"))}</w:tc></w:tr></w:tbl>`,
    heading(1, "Part Two: Storm"),
    heading(2, "Chapter 3 — Zoë"),
    para(run("The storm came at night.", "<w:strike/>")),
    para(
      run("Page ") +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
        run("7") +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>`,
    ),
  ].join("\n");
}

export function buildDocx(
  bodyXml: string,
  options: { macro?: boolean; extra?: ZipInput[]; prolog?: string } = {},
): Buffer {
  const files: ZipInput[] = [
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    },
    {
      name: "word/_rels/document.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/><Relationship Id="rIdLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.org/chart" TargetMode="External"/><Relationship Id="rIdBad" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/></Relationships>`,
    },
    {
      name: "word/document.xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${options.prolog ?? ""}<w:document ${W}><w:body>${bodyXml}<w:sectPr/></w:body></w:document>`,
    },
    { name: "word/styles.xml", data: STYLES },
    { name: "word/numbering.xml", data: NUMBERING },
    {
      name: "word/media/image1.png",
      data: Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"),
      compress: false,
    },
    ...(options.macro
      ? [{ name: "word/vbaProject.bin", data: Buffer.from("not a real macro") }]
      : []),
    ...(options.extra ?? []),
  ];
  return createZip(files, FIXTURE_DATE);
}

export const GATE_HTML = `<!doctype html><html><head><title>Ignored</title><style>p{color:red}</style><script>alert("x")</script></head>
<body>
<h1>Chapter 1 — Élodie</h1>
<p>Élodie <strong>arrived</strong> at the <em>harbour</em>.<br>Second line &amp; more &eacute;.</p>
<p style="text-align:center">* * *</p>
<p>Søren <a href="https://example.org/a">linked</a> and <a href="javascript:alert(1)">bad</a>.
<ul><li>One<ul><li>One-a</li></ul></li><li>Two</ul>
<img src="https://example.org/remote.png" alt="Remote picture">
<blockquote><p>A quoted line.</p></blockquote>
<h1>Chapter 2</h1>
<p><span style="font-weight:bold">Styled bold</span> and <u>under</u> and <s>struck</s>.</p>
<table><tr><td>Cell A</td><td>Cell B</td></tr></table>
<iframe src="https://example.org/frame"></iframe>
</body></html>`;

export const GATE_MARKDOWN = `---
title: Front matter
---
# Part One

## Chapter 1 — Élodie

Élodie **arrived** at the *harbour*
before dawn.\\
Line two.

***

Søren [linked](https://example.org/a) and [bad](javascript:alert(1)).

- One
  - One-a
- Two

1. First
2. Second

> A quoted line.

![Remote](https://example.org/remote.png)

## Chapter 2

Text with \`code\` and ~~struck~~ and <span>html</span>.
`;

export const GATE_TEXT = `PART ONE

Chapter 1

Élodie arrived at the harbour.
She waited.

***

Søren came later.

Chapter 2

Zoë slept.
`;
