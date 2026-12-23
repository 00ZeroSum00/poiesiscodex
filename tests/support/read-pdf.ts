// Reads a PDF back with pdfjs, the way a PDF reader would: each page's words with where they are.

export interface PdfText {
  text: string;
  x: number;
  /** From the top of the page. */
  y: number;
  width: number;
  size: number;
  font: string;
}
export interface PdfPage {
  width: number;
  height: number;
  items: PdfText[];
  /** The page's text, lines joined with spaces. */
  text: string;
}

export async function readPdf(data: Buffer) {
  const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(data), verbosity: 0 });
  const doc = await task.promise;
  const pages: PdfPage[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const [, , width = 0, height = 0] = page.view;
    const content = await page.getTextContent();
    const items: PdfText[] = [];
    let text = "";
    for (const item of content.items) {
      if (!("str" in item)) continue;
      const [, , , size = 0, x = 0, y = 0] = item.transform as number[];
      if (item.str.trim())
        items.push({
          text: item.str,
          x,
          y: height - y,
          width: item.width,
          size: Math.abs(size),
          font: item.fontName,
        });
      text += item.str + (item.hasEOL ? " " : "");
    }
    pages.push({ width, height, items, text: text.replace(/\s+/g, " ").trim() });
  }
  const { info } = await doc.getMetadata();
  type Bookmark = { title: string; items: Bookmark[] };
  const outline = (await doc.getOutline()) as Bookmark[] | null;
  const result = { pages, info: info as Record<string, unknown>, outline: outline ?? [] };
  await task.destroy();
  return result;
}
