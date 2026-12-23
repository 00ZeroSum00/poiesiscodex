import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createZip, readZip, unsafeName, ZipError } from "@/server/archive/zip.ts";

// ADR-071: the in-house ZIP writer and strict reader.

function roundTrip(entries: Parameters<typeof createZip>[0]) {
  return readZip(createZip(entries));
}

/** A one-file archive built by hand, so the tests can produce what the writer never would. */
function handMade(options: {
  name?: string;
  data?: Buffer;
  declaredSize?: number;
  flags?: number;
  method?: number;
  checksum?: number;
}): Buffer {
  const name = Buffer.from(options.name ?? "a.txt", "utf8");
  const raw = options.data ?? Buffer.from("hello");
  const method = options.method ?? 0;
  const body = method === 8 ? deflateRawSync(raw) : raw;
  const size = options.declaredSize ?? raw.length;
  const flags = options.flags ?? 0x0800;
  const checksum = options.checksum ?? crc(raw);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(flags, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(flags, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(body.length, 20);
  central.writeUInt32LE(size, 24);
  central.writeUInt16LE(name.length, 28);
  const directory = Buffer.concat([central, name]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(30 + name.length + body.length, 16);
  return Buffer.concat([local, name, body, directory, end]);
}

function crc(data: Buffer): number {
  let value = ~0;
  for (const byte of data) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
  }
  return ~value >>> 0;
}

describe("ZIP writer and reader (ADR-071)", () => {
  it("round-trips stored and deflated files, UTF-8 names and empty files", () => {
    const files = roundTrip([
      { name: "manifest.json", data: '{"a":1}' },
      { name: "data/scènes.json", data: "x".repeat(10_000) },
      { name: "assets/1/original", data: Buffer.from([1, 2, 3, 255]), compress: false },
      { name: "empty.txt", data: "" },
    ]);
    expect([...files.keys()]).toEqual([
      "manifest.json",
      "data/scènes.json",
      "assets/1/original",
      "empty.txt",
    ]);
    expect(files.get("data/scènes.json")?.toString()).toBe("x".repeat(10_000));
    expect([...(files.get("assets/1/original") ?? [])]).toEqual([1, 2, 3, 255]);
    expect(files.get("empty.txt")?.length).toBe(0);
  });

  it("compresses text", () => {
    expect(createZip([{ name: "a.txt", data: "abc".repeat(10_000) }]).length).toBeLessThan(1_000);
  });

  it("accepts a hand-made archive from another tool", () => {
    expect(
      readZip(handMade({ method: 8 }))
        .get("a.txt")
        ?.toString(),
    ).toBe("hello");
  });

  it.each([
    ["../evil.txt"],
    ["/etc/passwd"],
    ["a\\b.txt"],
    ["C:/x.txt"],
    ["a/./b"],
    ["a//b"],
    ["nul\u0000.txt"],
    ["con."],
    ["what?.txt"],
  ])("refuses the unsafe name %j", (name) => {
    expect(unsafeName(name)).not.toBeNull();
    expect(() => readZip(handMade({ name }))).toThrow(ZipError);
    expect(() => createZip([{ name, data: "x" }])).toThrow(ZipError);
  });

  it("refuses duplicate names, also when only the case differs", () => {
    expect(() =>
      createZip([
        { name: "a.txt", data: "1" },
        { name: "A.txt", data: "2" },
      ]),
    ).toThrow(/Duplicate/);
  });

  it("refuses encryption, unknown methods and non-UTF-8 names", () => {
    expect(() => readZip(handMade({ flags: 0x0801 }))).toThrow(/Encrypted/);
    expect(() => readZip(handMade({ method: 12 }))).toThrow(/compression method/);
    expect(() => readZip(handMade({ name: "caf\u00e9.txt", flags: 0 }))).toThrow(/UTF-8/);
  });

  it("refuses a checksum mismatch and a lying size", () => {
    expect(() => readZip(handMade({ checksum: 1234 }))).toThrow(/checksum/);
    expect(() => readZip(handMade({ method: 8, declaredSize: 2 }))).toThrow(ZipError);
    expect(() => readZip(handMade({ method: 8, declaredSize: 50 }))).toThrow(ZipError);
  });

  it("enforces the file count and size limits before unpacking", () => {
    const bomb = createZip([{ name: "zeros", data: Buffer.alloc(5_000_000) }]);
    expect(bomb.length).toBeLessThan(20_000);
    expect(() =>
      readZip(bomb, { maxFiles: 10, maxFileBytes: 1_000_000, maxTotalBytes: 10_000_000 }),
    ).toThrow(/too large/);
    const many = createZip(
      Array.from({ length: 5 }, (_, index) => ({ name: `f${String(index)}`, data: "x" })),
    );
    expect(() => readZip(many, { maxFiles: 4, maxFileBytes: 100, maxTotalBytes: 100 })).toThrow(
      /too many files/,
    );
    const total = createZip([
      { name: "a", data: Buffer.alloc(600) },
      { name: "b", data: Buffer.alloc(600) },
    ]);
    expect(() => readZip(total, { maxFiles: 10, maxFileBytes: 1000, maxTotalBytes: 1000 })).toThrow(
      /too much data/,
    );
  });

  it("refuses entries that overlap (one body shared by many names)", () => {
    const archive = createZip([
      { name: "a", data: "first" },
      { name: "b", data: "second" },
    ]);
    // Point the second central record at the first file's local header.
    const centralAt = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    const second = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), centralAt + 4);
    archive.writeUInt32LE(0, second + 42);
    expect(() => readZip(archive)).toThrow(ZipError);
  });

  it("refuses garbage, truncation and ZIP64 markers", () => {
    expect(() => readZip(Buffer.from("not a zip at all, just text"))).toThrow(/not a ZIP/);
    const archive = createZip([{ name: "a.txt", data: "hello" }]);
    expect(() => readZip(archive.subarray(0, archive.length - 5))).toThrow(ZipError);
    const zip64 = Buffer.from(archive);
    zip64.writeUInt32LE(0xffffffff, zip64.length - 22 + 16);
    expect(() => readZip(zip64)).toThrow(/ZIP64/);
  });
});
