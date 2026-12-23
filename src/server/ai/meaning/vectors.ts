import { ProviderError } from "@/server/ai/errors.ts";

// Vectors as they are stored and compared (ADR-150): one signed byte per dimension, which is a
// quarter of the size and keeps the order of results practically the same. Pure.

const MOST_DIMENSIONS = 8192;

/** Checks what a model returned, whatever model it is, and packs it. */
export function packVectors(raw: unknown, expected: number): Int8Array[] {
  const bad = (detail: string) => new ProviderError("bad_response", detail);
  if (!Array.isArray(raw) || raw.length !== expected) {
    throw bad("The model didn't return one vector per text.");
  }
  let size = 0;
  return raw.map((row: unknown) => {
    if (!Array.isArray(row) || row.length === 0 || row.length > MOST_DIMENSIONS) {
      throw bad("The model returned an unusable vector.");
    }
    size ||= row.length;
    if (row.length !== size) throw bad("The model returned vectors of different sizes.");
    let most = 0;
    for (const value of row as unknown[]) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        throw bad("The model returned something other than numbers.");
      }
      most = Math.max(most, Math.abs(value));
    }
    if (most === 0) throw bad("The model returned an empty vector.");
    return Int8Array.from(row as number[], (value) => Math.round((value / most) * 127));
  });
}

export function joinVectors(vectors: readonly Int8Array[]): Uint8Array<ArrayBuffer> {
  const size = vectors[0]?.length ?? 0;
  const out = new Int8Array(size * vectors.length);
  vectors.forEach((v, i) => {
    out.set(v, i * size);
  });
  return new Uint8Array(out.buffer);
}

/** The stored vectors, one per hash; none when the row doesn't add up. */
export function splitVectors(bytes: Uint8Array, count: number): Int8Array[] {
  if (count === 0 || bytes.length === 0 || bytes.length % count !== 0) return [];
  const size = bytes.length / count;
  return Array.from(
    { length: count },
    (_, i) => new Int8Array(bytes.buffer, bytes.byteOffset + i * size, size),
  );
}

/** Cosine similarity; -1 for vectors of different models. */
export function similarity(a: Int8Array, b: Int8Array): number {
  if (a.length !== b.length) return -1;
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    aa += x * x;
    bb += y * y;
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : -1;
}
