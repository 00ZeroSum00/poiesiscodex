import "server-only";
import { createZip, type ZipInput } from "@/server/archive/zip.ts";
import { docToHtml, escapeHtml, languageTag } from "@/shared/editor/html.ts";
import type { DocxAct, DocxOptions } from "@/server/services/manuscript/docx.ts";

// EPUB 3 export (IO-009, ADR-145), written by hand into the in-house ZIP: a cover, a title
// page, one file per chapter (and per act title), a contents page readers can navigate, and
// the older NCX contents for readers that only know EPUB 2. No scripts, no remote resources,
// no fonts: the reader's own settings decide how text looks.

export interface EpubMeta {
  /** Stable for a novel, so a reader replaces the old copy instead of adding another. */
  id: string;
  title: string;
  subtitle: string;
  author: string;
  description: string;
  language: string;
  /** Series name and book number, for library apps. */
  series: { title: string; number: string } | null;
  modified: Date;
}

export interface EpubInput {
  meta: EpubMeta;
  /** The whole novel gets its cover and title page; a part of it does not. */
  whole: boolean;
  cover: { jpeg: Buffer; alt: string } | null;
  acts: DocxAct[];
  options: DocxOptions;
}

const STYLE = `body{margin:0 5%;line-height:1.5}
h1,h2,h3,h4{font-weight:600;line-height:1.25;text-align:center;page-break-after:avoid;break-after:avoid}
h1{margin:3em 0 1.5em}
p{margin:0;text-indent:1.4em}
h1+p,h2+p,h3+p,h4+p,.break+p,.chapter-subtitle+p,.summary+p,blockquote p:first-child,li p{text-indent:0}
.break{margin:1.2em 0;text-align:center;text-indent:0;letter-spacing:.3em}
.chapter-subtitle{margin:-1em 0 2em;text-align:center;text-indent:0;font-style:italic}
.summary{margin:0 0 1em;text-indent:0;font-style:italic}
.beat{margin:1em 0;padding-left:.75em;border-left:3px solid #999}
blockquote{margin:1em 1.5em}
.title-page{text-align:center}.title-page h1{margin-top:25%}.title-page p{margin:.5em 0;text-indent:0}
.act{margin-top:30%}
.cover{margin:0;padding:0;text-align:center}.cover img{max-width:100%;max-height:100%}
nav ol{list-style:none;padding-left:0}nav ol ol{padding-left:1.5em}nav li{margin:.4em 0}
`;

/** Drops the characters XML cannot hold (escaping is done where text is written). */
const clean = (xml: string) =>
  // eslint-disable-next-line no-control-regex -- they are what is removed
  xml.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "");

interface Page {
  id: string;
  file: string;
  title: string;
  body: string;
  bodyClass?: string;
}

function page(language: string, { title, body, bodyClass }: Page): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${language}" xml:lang="${language}">
<head>
<meta charset="UTF-8"/>
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ""}>
${body}
</body>
</html>
`;
}

interface TocItem {
  title: string;
  file: string;
  children: TocItem[];
}

function navList(items: TocItem[]): string {
  return `<ol>${items
    .map(
      (item) =>
        `<li><a href="${item.file}">${escapeHtml(item.title)}</a>${item.children.length > 0 ? navList(item.children) : ""}</li>`,
    )
    .join("\n")}</ol>`;
}

export function manuscriptToEpub({ meta, whole, cover, acts, options }: EpubInput): Buffer {
  const language = languageTag(meta.language);
  const pages: Page[] = [];
  const toc: TocItem[] = [];
  const title = meta.title.trim() || "Untitled";

  if (whole && cover) {
    pages.push({
      id: "cover",
      file: "cover.xhtml",
      title: "Cover",
      bodyClass: "cover",
      body: `<section epub:type="cover"><img src="cover.jpg" alt="${escapeHtml(cover.alt || `Cover of ${title}`)}"/></section>`,
    });
  }
  if (whole) {
    pages.push({
      id: "title-page",
      file: "title.xhtml",
      title,
      body: `<section class="title-page" epub:type="titlepage">
<h1>${escapeHtml(title)}</h1>
${meta.subtitle ? `<p>${escapeHtml(meta.subtitle)}</p>\n` : ""}${meta.author ? `<p>${escapeHtml(meta.author)}</p>\n` : ""}</section>`,
    });
  }
  const html = {
    includeBeats: options.includeBeats,
    includeExcludedSections: options.includeExcludedSections,
    xhtml: true,
    topHeading: 2,
  } as const;
  let chapterNumber = 0;
  acts.forEach((act, actIndex) => {
    let list = toc;
    if (options.actTitles && act.title) {
      const file = `act-${String(actIndex + 1)}.xhtml`;
      pages.push({
        id: `act-${String(actIndex + 1)}`,
        file,
        title: act.title,
        body: `<section epub:type="part"><h1 class="act">${escapeHtml(act.title)}</h1></section>`,
      });
      const item: TocItem = { title: act.title, file, children: [] };
      toc.push(item);
      list = item.children;
    }
    for (const chapter of act.chapters) {
      chapterNumber += 1;
      const name = `chapter-${String(chapterNumber).padStart(3, "0")}`;
      const parts = [`<h1>${escapeHtml(chapter.title)}</h1>`];
      if (options.chapterSubtitles && chapter.subtitle)
        parts.push(`<p class="chapter-subtitle">${escapeHtml(chapter.subtitle)}</p>`);
      const scenes = chapter.scenes
        .map((scene) =>
          [
            options.sceneSummaries && scene.summary
              ? `<p class="summary">${escapeHtml(scene.summary)}</p>`
              : "",
            docToHtml(scene.doc, html),
          ]
            .filter(Boolean)
            .join("\n"),
        )
        .filter(Boolean);
      parts.push(scenes.join('\n<p class="break" aria-hidden="true">* * *</p>\n'));
      pages.push({
        id: name,
        file: `${name}.xhtml`,
        title: chapter.title,
        body: `<section epub:type="chapter">\n${parts.filter(Boolean).join("\n")}\n</section>`,
      });
      list.push({ title: chapter.title, file: `${name}.xhtml`, children: [] });
    }
  });

  // A book needs something to read and to list, even when nothing has been written yet.
  if (toc.length === 0) {
    const first = pages.find((p) => p.id === "title-page") ?? {
      id: "empty",
      file: "empty.xhtml",
      title,
      body: `<h1>${escapeHtml(title)}</h1>`,
    };
    if (!pages.includes(first)) pages.push(first);
    toc.push({ title, file: first.file, children: [] });
  }

  const start = toc[0]?.file ?? "";
  const nav = page(language, {
    id: "nav",
    file: "nav.xhtml",
    title: "Contents",
    body: `<nav epub:type="toc" id="toc" role="doc-toc"><h1>Contents</h1>
${navList(toc)}</nav>
<nav epub:type="landmarks" id="landmarks" hidden="hidden"><h2>Guide</h2>
<ol>${whole && cover ? '<li><a epub:type="cover" href="cover.xhtml">Cover</a></li>' : ""}<li><a epub:type="toc" href="nav.xhtml">Contents</a></li><li><a epub:type="bodymatter" href="${start}">Start of the text</a></li></ol></nav>`,
  });

  const urn = `urn:uuid:${meta.id}`;
  let play = 0;
  const points = (items: TocItem[]): string =>
    items
      .map((item) => {
        play += 1;
        return `<navPoint id="point-${String(play)}" playOrder="${String(play)}"><navLabel><text>${escapeHtml(item.title)}</text></navLabel><content src="${item.file}"/>${points(item.children)}</navPoint>`;
      })
      .join("\n");
  const depth = toc.some((item) => item.children.length > 0) ? 2 : 1;
  const ncx = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${language}">
<head><meta name="dtb:uid" content="${urn}"/><meta name="dtb:depth" content="${String(depth)}"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>
<docTitle><text>${escapeHtml(title)}</text></docTitle>
<navMap>
${points(toc)}
</navMap>
</ncx>
`;

  // The contents page comes after the title page, before the text.
  const front = pages.filter((p) => p.id === "cover" || p.id === "title-page");
  const rest = pages.filter((p) => !front.includes(p));
  const spine = [...front.map((p) => p.id), "nav", ...rest.map((p) => p.id)];
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${language}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="book-id">${urn}</dc:identifier>
<dc:title id="title">${escapeHtml(title)}</dc:title>
<dc:language>${language}</dc:language>
${meta.author ? `<dc:creator id="author">${escapeHtml(meta.author)}</dc:creator>\n<meta refines="#author" property="role" scheme="marc:relators">aut</meta>\n` : ""}${meta.description ? `<dc:description>${escapeHtml(meta.description)}</dc:description>\n` : ""}<meta property="dcterms:modified">${meta.modified.toISOString().replace(/\.\d+Z$/, "Z")}</meta>
${meta.series ? `<meta property="belongs-to-collection" id="series">${escapeHtml(meta.series.title)}</meta>\n<meta refines="#series" property="collection-type">series</meta>\n<meta refines="#series" property="group-position">${meta.series.number}</meta>\n` : ""}<meta property="schema:accessMode">textual</meta>
${whole && cover ? '<meta property="schema:accessMode">visual</meta>\n' : ""}<meta property="schema:accessModeSufficient">textual</meta>
<meta property="schema:accessibilityFeature">tableOfContents</meta>
<meta property="schema:accessibilityFeature">structuralNavigation</meta>
<meta property="schema:accessibilityHazard">none</meta>
${whole && cover ? '<meta name="cover" content="cover-image"/>\n' : ""}</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
<item id="style" href="style.css" media-type="text/css"/>
${whole && cover ? '<item id="cover-image" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>\n' : ""}${pages.map((p) => `<item id="${p.id}" href="${p.file}" media-type="application/xhtml+xml"/>`).join("\n")}
</manifest>
<spine toc="ncx">
${spine.map((id) => `<itemref idref="${id}"/>`).join("\n")}
</spine>
</package>
`;

  const files: ZipInput[] = [
    // First and uncompressed, so programs can recognise the file (OCF 4.2).
    { name: "mimetype", data: "application/epub+zip", compress: false },
    {
      name: "META-INF/container.xml",
      data: `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`,
    },
    { name: "EPUB/package.opf", data: clean(opf) },
    { name: "EPUB/nav.xhtml", data: clean(nav) },
    { name: "EPUB/toc.ncx", data: clean(ncx) },
    { name: "EPUB/style.css", data: STYLE },
    ...(whole && cover ? [{ name: "EPUB/cover.jpg", data: cover.jpeg, compress: false }] : []),
    ...pages.map((p) => ({ name: `EPUB/${p.file}`, data: clean(page(language, p)) })),
  ];
  return createZip(files, meta.modified);
}
