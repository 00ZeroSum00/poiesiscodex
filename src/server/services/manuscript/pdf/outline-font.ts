import "server-only";
import type { Font, Glyph } from "fontkit";

// Embeds the letters a PDF uses as a small TrueType font (ADR-146). fontkit reads our WOFF2
// variable fonts, but its own subset writer copies raw glyph data, which WOFF2 stores in
// another form, so it fails on them. The outlines fontkit works out (weight applied) are
// right, and are written here as plain glyphs. PDF readers need only these six tables.

interface Encoded {
  data: Buffer;
  points: number;
  contours: number;
  xMin: number;
}

/** One glyph's outline as TrueType "glyf" data: simple contours, two-byte coordinates. */
export function encodeGlyph(commands: { command: string; args: number[] }[]): Encoded {
  const contours: [number, number, 0 | 1][][] = [];
  for (const { command, args } of commands) {
    const [a = 0, b = 0, c = 0, d = 0] = args.map(Math.round);
    const contour = contours[contours.length - 1];
    if (command === "moveTo") contours.push([[a, b, 1]]);
    else if (command === "lineTo") contour?.push([a, b, 1]);
    else if (command === "quadraticCurveTo") contour?.push([a, b, 0], [c, d, 1]);
    else if (command !== "closePath") throw new Error(`Unexpected outline command ${command}.`);
  }
  for (const contour of contours) {
    // A contour closes itself: drop a last point that repeats the first.
    const first = contour[0];
    const last = contour[contour.length - 1];
    if (contour.length > 1 && first && last?.[2] && first[0] === last[0] && first[1] === last[1])
      contour.pop();
  }
  const points = contours.flat();
  if (points.length === 0) return { data: Buffer.alloc(0), points: 0, contours: 0, xMin: 0 };
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const xMin = Math.min(...xs);
  const out = Buffer.alloc(12 + contours.length * 2 + points.length * 5 + 3);
  let at = 0;
  const int16 = (value: number) => {
    at = out.writeInt16BE(value, at);
  };
  [contours.length, xMin, Math.min(...ys), Math.max(...xs), Math.max(...ys)].forEach(int16);
  let end = -1;
  for (const contour of contours) int16((end += contour.length));
  int16(0); // no instructions
  for (const point of points) at = out.writeUInt8(point[2], at);
  for (const axis of [xs, ys]) {
    let previous = 0;
    for (const value of axis) {
      int16(value - previous);
      previous = value;
    }
  }
  return {
    data: out.subarray(0, (at + 3) & ~3),
    points: points.length,
    contours: contours.length,
    xMin,
  };
}

function sfnt(tables: [string, Buffer][]): Buffer {
  const header = Buffer.alloc(12 + 16 * tables.length);
  const power = 2 ** Math.floor(Math.log2(tables.length));
  header.writeUInt32BE(0x00010000, 0);
  header.writeUInt16BE(tables.length, 4);
  header.writeUInt16BE(power * 16, 6);
  header.writeUInt16BE(Math.log2(power), 8);
  header.writeUInt16BE(tables.length * 16 - power * 16, 10);
  let offset = header.length;
  const body = tables.map(([tag, data], index) => {
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
    let sum = 0;
    for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
    const at = 12 + index * 16;
    header.write(tag, at, "latin1");
    header.writeUInt32BE(sum, at + 4);
    header.writeUInt32BE(offset, at + 8);
    header.writeUInt32BE(data.length, at + 12);
    offset += padded.length;
    return padded;
  });
  return Buffer.concat([header, ...body]);
}

/** What pdfkit asks of a subset: a number for each glyph used, and the font file at the end. */
export class OutlineSubset {
  private readonly font: Font;
  private readonly ids: number[] = [];
  private readonly numbers = new Map<number, number>();

  constructor(font: Font) {
    this.font = font;
    this.includeGlyph(0);
  }

  includeGlyph(glyph: number | Glyph): number {
    const id = typeof glyph === "number" ? glyph : glyph.id;
    const known = this.numbers.get(id);
    if (known !== undefined) return known;
    this.ids.push(id);
    this.numbers.set(id, this.ids.length - 1);
    return this.ids.length - 1;
  }

  encode(): Buffer {
    const { font, ids } = this;
    const hmtx = Buffer.alloc(ids.length * 4);
    const loca = Buffer.alloc((ids.length + 1) * 4);
    let maxPoints = 0;
    let maxContours = 0;
    let offset = 0;
    const glyf = ids.map((id, index) => {
      const glyph = font.getGlyph(id);
      const encoded = encodeGlyph(glyph.path.commands);
      maxPoints = Math.max(maxPoints, encoded.points);
      maxContours = Math.max(maxContours, encoded.contours);
      hmtx.writeUInt16BE(Math.round(glyph.advanceWidth), index * 4);
      hmtx.writeInt16BE(encoded.xMin, index * 4 + 2);
      offset += encoded.data.length;
      loca.writeUInt32BE(offset, (index + 1) * 4);
      return encoded.data;
    });

    const { bbox } = font;
    const head = Buffer.alloc(54);
    head.writeUInt32BE(0x00010000, 0);
    head.writeUInt32BE(0x00010000, 4);
    head.writeUInt32BE(0x5f0f3cf5, 12);
    head.writeUInt16BE(3, 16);
    head.writeUInt16BE(font.unitsPerEm, 18);
    [bbox.minX, bbox.minY, bbox.maxX, bbox.maxY].forEach((value, i) =>
      head.writeInt16BE(Math.round(value), 36 + i * 2),
    );
    head.writeUInt16BE(8, 46);
    head.writeInt16BE(2, 48);
    head.writeInt16BE(1, 50); // long offsets in loca

    const hhea = Buffer.alloc(36);
    hhea.writeUInt32BE(0x00010000, 0);
    hhea.writeInt16BE(Math.round(font.ascent), 4);
    hhea.writeInt16BE(Math.round(font.descent), 6);
    hhea.writeUInt16BE(font.unitsPerEm * 2, 10);
    hhea.writeInt16BE(1, 18);
    hhea.writeUInt16BE(ids.length, 34);

    const maxp = Buffer.alloc(32);
    maxp.writeUInt32BE(0x00010000, 0);
    maxp.writeUInt16BE(ids.length, 4);
    maxp.writeUInt16BE(maxPoints, 6);
    maxp.writeUInt16BE(maxContours, 8);
    maxp.writeUInt16BE(2, 14);

    return sfnt([
      ["glyf", Buffer.concat(glyf)],
      ["head", head],
      ["hhea", hhea],
      ["hmtx", hmtx],
      ["loca", loca],
      ["maxp", maxp],
    ]);
  }
}
