// CSV for review tables (REV-006, ADR-105): UTF-8 with BOM, comma-separated, every field
// quoted, CRLF. Cells that a spreadsheet would run as a formula get a leading apostrophe.

const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: string | number | boolean | null): string {
  let text = value === null ? "" : String(value);
  if (typeof value === "string" && FORMULA_START.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function toCsv(header: string[], rows: (string | number | boolean | null)[][]): string {
  return `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

/** A safe file name from a novel title and table name. */
export function csvFileName(novelTitle: string, table: string): string {
  return `${fileBase(`${novelTitle} ${table}`) || "review"}.csv`;
}

/** A title as a file name: letters, digits, dashes; "" when nothing is left. */
export function fileBase(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N} _-]+/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 80);
}
