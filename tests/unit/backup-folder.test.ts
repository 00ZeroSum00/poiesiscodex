// The question prod:setup asks about backups (ADR-153).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backupFolderIn, chooseBackupDir } from "../../scripts/lib/backup-folder.ts";
import { parseProdArgs } from "../../scripts/lib/prod.ts";

const target = parseProdArgs([], path.resolve(import.meta.dirname, "../.."));
let dir: string;
let suggested: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "poiesis-folder-"));
  suggested = path.join(dir, "suggested");
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A terminal where someone types each answer when asked. */
function typing(answers: (string | null)[]) {
  const input = new PassThrough();
  const output = new PassThrough();
  let shown = "";
  output.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    shown += text;
    if (!text.includes("Place [")) return;
    const answer = answers.shift();
    if (answer === null || answer === undefined) input.end();
    else input.write(`${answer}\n`);
  });
  return { terminal: { input, output }, shown: () => shown };
}

describe("choosing the backup folder", () => {
  it("takes the suggested folder on Enter and creates it, leaving no test file", async () => {
    const { terminal } = typing([""]);
    expect(await chooseBackupDir(target, undefined, terminal, suggested)).toBe(suggested);
    expect(readdirSync(suggested)).toEqual([]);
  });

  it("asks again until the folder can be used", async () => {
    const file = path.join(dir, "a-file");
    writeFileSync(file, "x");
    const place = path.join(dir, "My Books");
    const chosen = path.join(place, "PoiesisCodexBackups");
    const { terminal, shown } = typing(["backups", path.join(file, "x"), `"${place}"`]);
    expect(await chooseBackupDir(target, undefined, terminal, suggested)).toBe(chosen);
    expect(shown()).toContain("must be a full path");
    expect(shown()).toContain("Can't write to");
    expect(existsSync(suggested)).toBe(false);
  });

  it("stops with a message when the question is cancelled", async () => {
    const { terminal } = typing([null]);
    await expect(chooseBackupDir(target, undefined, terminal, suggested)).rejects.toThrow(
      /Nothing was installed/,
    );
  });

  it("doesn't ask when a folder was given or there is no terminal", async () => {
    const given = path.join(dir, "given");
    expect(await chooseBackupDir(target, given, undefined, suggested)).toBe(
      path.join(given, "PoiesisCodexBackups"),
    );
    expect(await chooseBackupDir(target, undefined, undefined, suggested)).toBe(suggested);
    await expect(chooseBackupDir(target, "relative", undefined, suggested)).rejects.toThrow(
      /full path/,
    );
  });

  it("makes its own folder in the place given, and leaves the person's files alone", async () => {
    const documents = path.join(dir, "Documents");
    mkdirSync(documents);
    writeFileSync(path.join(documents, "letter.txt"), "mine");
    const { terminal } = typing([documents]);
    const chosen = await chooseBackupDir(target, undefined, terminal, suggested);
    expect(chosen).toBe(path.join(documents, "PoiesisCodexBackups"));
    expect(readdirSync(documents).sort()).toEqual(["PoiesisCodexBackups", "letter.txt"]);
    // A path that names such a folder already isn't given another one inside.
    for (const named of [chosen, path.join(chosen, "production"), chosen.toLowerCase()])
      expect(backupFolderIn(named, target)).toBe(named);
    expect(backupFolderIn(documents, { ...target, rehearsal: true })).toBe(documents);
  });
});
