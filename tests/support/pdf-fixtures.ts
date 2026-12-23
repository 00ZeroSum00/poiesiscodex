// A minimal PDF writer for synthetic research fixtures (ADR-123): one page per entry, each
// line drawn with the standard Helvetica font. An empty page list item gives a page with no
// text layer, like a scanned page. Text is ASCII only (escaped for PDF strings).

function escape(text: string): string {
  return text.replace(/[\\()]/g, (char) => `\\${char}`);
}

export function makePdf(pages: string[][]): Buffer {
  const objects: string[] = [];
  const pageIds: number[] = [];
  // 1: catalog, 2: pages, 3: font; then a page and its content stream per page.
  let next = 4;
  const bodies: Record<number, string> = {};
  for (const lines of pages) {
    const pageId = next++;
    const contentId = next++;
    pageIds.push(pageId);
    const stream = lines.length
      ? `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((line) => `(${escape(line)}) Tj T*`).join(" ")} ET`
      : "0 0 1 rg 72 72 200 200 re f";
    bodies[pageId] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${String(contentId)} 0 R >>`;
    bodies[contentId] =
      `<< /Length ${String(Buffer.byteLength(stream))} >>\nstream\n${stream}\nendstream`;
  }
  bodies[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  bodies[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${String(id)} 0 R`).join(" ")}] /Count ${String(pageIds.length)} >>`;
  bodies[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < next; id++) {
    offsets[id] = Buffer.byteLength(out);
    out += `${String(id)} 0 obj\n${bodies[id] ?? ""}\nendobj\n`;
    objects.push(String(id));
  }
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${String(next)}\n0000000000 65535 f \n`;
  for (let id = 1; id < next; id++) out += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${String(next)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
