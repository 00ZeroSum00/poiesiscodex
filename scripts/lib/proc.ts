import { spawn, type SpawnOptions } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, readdir, copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { pipeline } from "node:stream/promises";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs a command without a shell and collects output. */
export function run(
  command: string,
  args: string[],
  options: SpawnOptions = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      ...options,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

export async function runOrThrow(
  command: string,
  args: string[],
  options: SpawnOptions = {},
): Promise<string> {
  const result = await run(command, args, options);
  if (result.code !== 0) {
    throw new Error(
      `${command} ${args.slice(0, 6).join(" ")} … failed (${result.code}): ${result.stderr.trim()}`,
    );
  }
  return result.stdout;
}

/** Streams a command's stdout into a file (used for pg_dump). */
export function runToFile(command: string, args: string[], file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const out = createWriteStream(file);
    child.stdout.pipe(out);
    child.on("error", reject);
    child.on("close", (code) => {
      out.end(() => {
        if (code === 0) resolve();
        else reject(new Error(`${command} failed (${code ?? "signal"}): ${stderr.trim()}`));
      });
    });
  });
}

/** Feeds a file into a command's stdin (used for pg_restore). */
export function runFromFile(command: string, args: string[], file: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { shell: false, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
    pipeline(createReadStream(file), child.stdin).catch((error: unknown) => {
      stderr += String(error);
    });
  });
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

export interface CopiedFile {
  path: string;
  bytes: number;
  sha256: string;
}

/**
 * Copies a directory tree file by file, hashing each file. Symbolic links are skipped and
 * reported, so a link can never pull files from outside the tree into a backup.
 */
export async function copyTree(
  from: string,
  to: string,
  /** Top-level entries to leave out, by name. */
  skipTop?: (name: string) => boolean,
): Promise<{ files: CopiedFile[]; skippedLinks: string[] }> {
  const files: CopiedFile[] = [];
  const skippedLinks: string[] = [];
  async function walk(relative: string): Promise<void> {
    const source = path.join(from, relative);
    const entries = await readdir(source, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (relative === "" && skipTop?.(entry.name)) continue;
      const rel = path.join(relative, entry.name);
      const info = await lstat(path.join(from, rel));
      if (info.isSymbolicLink()) {
        skippedLinks.push(rel.split(path.sep).join("/"));
      } else if (info.isDirectory()) {
        await mkdir(path.join(to, rel), { recursive: true });
        await walk(rel);
      } else if (info.isFile()) {
        await mkdir(path.dirname(path.join(to, rel)), { recursive: true });
        await copyFile(path.join(from, rel), path.join(to, rel));
        files.push({
          path: rel.split(path.sep).join("/"),
          bytes: info.size,
          sha256: await sha256File(path.join(to, rel)),
        });
      }
    }
  }
  await mkdir(to, { recursive: true });
  await walk("");
  return { files, skippedLinks };
}

export function timestamp(date = new Date()): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");
}
