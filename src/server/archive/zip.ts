import "server-only";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

// A small, strict ZIP writer and reader (ADR-071) for Word export and project bundles.
// Writer: stored or deflated entries, UTF-8 names, no ZIP64 (archives stay under 4 GiB).
// Reader: never touches the disk and refuses anything it does not need to understand:
// encryption, ZIP64, multi-disk archives, methods other than stored/deflate, unsafe or
// duplicate names, overlapping entries, CRC or size mismatches and oversized content.

export interface ZipInput {
  name: string;
  data: Buffer | string;
  /** Deflate this entry (default true; images are already compressed). */
  compress?: boolean;
}

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const END_SIG = 0x06054b50;
const UTF8_FLAG = 0x0800;
const MAX_U32 = 0xffffffff;

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(Math.max(date.getUTCFullYear(), 1980), 2107);
  return {
    time:
      (date.getUTCHours() << 11) |
      (date.getUTCMinutes() << 5) |
      Math.floor(date.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

/** Builds a ZIP archive in memory. Names are checked with the reader's rules. */
export function createZip(entries: ZipInput[], modified = new Date()): Buffer {
  const { time, date } = dosDateTime(modified);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (const entry of entries) {
    const problem = unsafeName(entry.name);
    if (problem) throw new ZipError(`Invalid file name "${entry.name}": ${problem}.`);
    const key = entry.name.toLowerCase();
    if (seen.has(key)) throw new ZipError(`Duplicate file name "${entry.name}".`);
    seen.add(key);
    const raw = typeof entry.data === "string" ? Buffer.from(entry.data, "utf8") : entry.data;
    const deflate = entry.compress !== false && raw.length > 0;
    const body = deflate ? deflateRawSync(raw, { level: 6 }) : raw;
    const name = Buffer.from(entry.name, "utf8");
    const checksum = crc32(raw);
    if (offset + body.length > MAX_U32 || raw.length > MAX_U32) {
      throw new ZipError("The archive is too large.");
    }

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_SIG, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(UTF8_FLAG, 6);
    local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_SIG, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(UTF8_FLAG, 8);
    central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);

    locals.push(local, name, body);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_SIG, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  if (entries.length > 0xfffe) throw new ZipError("Too many files for one archive.");
  return Buffer.concat([...locals, directory, end]);
}

/**
 * Why a name is unsafe, or null. Only relative paths of plain segments, forward slashes,
 * no drive letters, control characters, "." or ".." segments, and nothing Windows refuses.
 */
export function unsafeName(name: string): string | null {
  if (name.length === 0 || name.length > 255) return "empty or too long";
  if (name.startsWith("/")) return "absolute path";
  if (name.includes("\\")) return "backslash";
  if (name.includes(":")) return "colon";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return "control character";
  if (/[<>"|?*]/.test(name)) return "reserved character";
  const segments = name.endsWith("/") ? name.slice(0, -1).split("/") : name.split("/");
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") return "unsafe path segment";
    if (segment.endsWith(".") || segment.endsWith(" ")) return "trailing dot or space";
  }
  return null;
}

export interface ZipLimits {
  /** Most files (directories included). */
  maxFiles: number;
  /** Most bytes after unpacking, all files together. */
  maxTotalBytes: number;
  /** Most bytes after unpacking, any one file. */
  maxFileBytes: number;
}

export const DEFAULT_LIMITS: ZipLimits = {
  maxFiles: 20_000,
  maxTotalBytes: 1024 * 1024 * 1024,
  maxFileBytes: 256 * 1024 * 1024,
};

interface CentralEntry {
  name: string;
  method: number;
  checksum: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

function findEnd(buffer: Buffer): number {
  const earliest = Math.max(0, buffer.length - (22 + 0xffff));
  for (let at = buffer.length - 22; at >= earliest; at--) {
    if (buffer.readUInt32LE(at) === END_SIG) return at;
  }
  throw new ZipError("This is not a ZIP file.");
}

/** Reads every file of an archive into memory, or throws ZipError. Directories are skipped. */
export function readZip(buffer: Buffer, limits: ZipLimits = DEFAULT_LIMITS): Map<string, Buffer> {
  if (buffer.length < 22) throw new ZipError("This is not a ZIP file.");
  const endAt = findEnd(buffer);
  const disk = buffer.readUInt16LE(endAt + 4);
  const startDisk = buffer.readUInt16LE(endAt + 6);
  const onDisk = buffer.readUInt16LE(endAt + 8);
  const count = buffer.readUInt16LE(endAt + 10);
  const directorySize = buffer.readUInt32LE(endAt + 12);
  const directoryAt = buffer.readUInt32LE(endAt + 16);
  if (count === 0xffff || directorySize === MAX_U32 || directoryAt === MAX_U32) {
    throw new ZipError("ZIP64 archives are not supported.");
  }
  if (disk !== 0 || startDisk !== 0 || onDisk !== count) {
    throw new ZipError("Archives split over several files are not supported.");
  }
  if (count > limits.maxFiles) throw new ZipError("The archive holds too many files.");
  if (directoryAt + directorySize > endAt) throw new ZipError("The archive is damaged.");

  const entries: CentralEntry[] = [];
  const names = new Set<string>();
  let total = 0;
  let at = directoryAt;
  for (let index = 0; index < count; index++) {
    if (at + 46 > endAt || buffer.readUInt32LE(at) !== CENTRAL_SIG) {
      throw new ZipError("The archive is damaged.");
    }
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const checksum = buffer.readUInt32LE(at + 16);
    const compressedSize = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const localOffset = buffer.readUInt32LE(at + 42);
    if (flags & 0x0001 || flags & 0x0040) throw new ZipError("Encrypted archives are refused.");
    if (method !== 0 && method !== 8) throw new ZipError("Unsupported compression method.");
    if (compressedSize === MAX_U32 || size === MAX_U32 || localOffset === MAX_U32) {
      throw new ZipError("ZIP64 archives are not supported.");
    }
    const nameEnd = at + 46 + nameLength;
    if (nameEnd > endAt) throw new ZipError("The archive is damaged.");
    const rawName = buffer.subarray(at + 46, nameEnd);
    if (!(flags & UTF8_FLAG) && rawName.some((byte) => byte > 0x7f)) {
      throw new ZipError("File names must be UTF-8.");
    }
    const name = new TextDecoder("utf-8", { fatal: true }).decode(rawName);
    const problem = unsafeName(name);
    if (problem) throw new ZipError(`Unsafe file name in the archive (${problem}).`);
    const key = name.toLowerCase();
    if (names.has(key)) throw new ZipError("The archive holds the same file twice.");
    names.add(key);
    if (size > limits.maxFileBytes) throw new ZipError("A file in the archive is too large.");
    total += size;
    if (total > limits.maxTotalBytes) throw new ZipError("The archive unpacks to too much data.");
    entries.push({ name, method, checksum, compressedSize, size, localOffset });
    at = nameEnd + extraLength + commentLength;
  }

  // Entries must not overlap each other or the directory (a known way to build ZIP bombs).
  const byOffset = [...entries].sort((a, b) => a.localOffset - b.localOffset);
  const files = new Map<string, Buffer>();
  for (let index = 0; index < byOffset.length; index++) {
    const entry = byOffset[index] as CentralEntry;
    const local = entry.localOffset;
    if (local + 30 > directoryAt || buffer.readUInt32LE(local) !== LOCAL_SIG) {
      throw new ZipError("The archive is damaged.");
    }
    const dataAt = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const dataEnd = dataAt + entry.compressedSize;
    const limit = byOffset[index + 1]?.localOffset ?? directoryAt;
    if (dataEnd > limit) throw new ZipError("The archive is damaged.");
    if (entry.name.endsWith("/")) continue;
    const data = buffer.subarray(dataAt, dataEnd);
    let content: Buffer;
    if (entry.method === 0) {
      if (entry.compressedSize !== entry.size) throw new ZipError("The archive is damaged.");
      content = Buffer.from(data);
    } else {
      try {
        content = inflateRawSync(data, { maxOutputLength: Math.max(1, entry.size) });
      } catch {
        throw new ZipError("A file in the archive could not be unpacked.");
      }
    }
    if (content.length !== entry.size || crc32(content) !== entry.checksum) {
      throw new ZipError("A file in the archive is damaged (checksum mismatch).");
    }
    files.set(entry.name, content);
  }
  return files;
}
