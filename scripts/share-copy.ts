// `pnpm share:copy <new folder>`: writes the committed source, without its history, to a new
// folder that can be put on GitHub or handed to someone (ADR-153).
//   pnpm share:copy D:/share/poiesiscodex
//
// Left out: everything marked `export-ignore` in .gitattributes (planning records, reference
// documents, notes about this computer). The copy is then searched for this computer's user
// name, the e-mail addresses in the Git history, home-folder paths, keys, settings files, links
// to files that aren't there, and any words listed in .share-private.txt (one per line, never
// committed). Anything found is listed and the command fails. It uploads nothing.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { cliArgs } from "./lib/env.ts";
import {
  brokenLinks,
  isPrivateFile,
  privateFindings,
  sharedPackage,
  withoutCopyrightLine,
} from "./lib/share.ts";

const root = path.resolve(import.meta.dirname, "..");

function git(...args: string[]): string {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true });
  if (result.status !== 0) throw new Error(`git ${args[0] ?? ""} failed: ${result.stderr}`);
  return result.stdout;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const [given, ...others] = cliArgs();
if (!given || given.startsWith("--") || others.length > 0) {
  fail("Usage: pnpm share:copy <new folder>");
}
const out = path.resolve(given);
const inRepo = path.relative(root, out);
if (!inRepo.startsWith("..") && !path.isAbsolute(inRepo)) {
  fail("Choose a folder outside this repository.");
}
if (existsSync(out) && readdirSync(out).length > 0) {
  fail(`${out} already has files in it. Choose a new or empty folder.`);
}
if (git("status", "--porcelain").trim() !== "") {
  fail("Commit your changes first: the copy is made from the last commit.");
}

mkdirSync(out, { recursive: true });
const archive = path.join(out, "share.tar");
git("archive", "--format=tar", "-o", archive, "HEAD");
// A relative name: some versions of tar read "D:" as another computer.
const untar = spawnSync("tar", ["-xf", "share.tar"], { cwd: out, encoding: "utf8" });
rmSync(archive);
if (untar.status !== 0) fail(`Unpacking failed: ${untar.stderr}`);

const packageFile = path.join(out, "package.json");
writeFileSync(packageFile, sharedPackage(readFileSync(packageFile, "utf8")));

const extra = path.join(root, ".share-private.txt");
const words = [
  userInfo().username,
  ...new Set(git("log", "--all", "--format=%ae%n%ce").split(/\r?\n/)),
  ...(existsSync(extra) ? readFileSync(extra, "utf8").split(/\r?\n/) : []),
]
  .map((word) => word.trim())
  .filter((word) => word.length > 2 && !word.endsWith("@anthropic.com"));

const files = readdirSync(out, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(out, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
  .sort();
const present = new Set(files);
const problems: string[] = ["LICENSE.md", "WRITING-PERMISSION.md", "NOTICE.txt"]
  .filter((file) => !present.has(file))
  .map((file) => `${file} is missing`);
for (const file of files) {
  if (isPrivateFile(file)) problems.push(`${file}: this kind of file should not be shared`);
  const bytes = readFileSync(path.join(out, file));
  // Pictures and fonts are searched too: they can carry a path or a name in their details.
  const text = bytes.toString(bytes.includes(0) ? "latin1" : "utf8");
  for (const found of privateFindings(withoutCopyrightLine(file, text), words))
    problems.push(`${file}:${found}`);
  if (file.endsWith(".md")) {
    for (const link of brokenLinks(file, text, present)) {
      problems.push(`${file}: links to ${link}, which isn't in the copy`);
    }
  }
}

console.log(`Copied ${String(files.length)} files to ${out} (no history; nothing uploaded).`);
if (problems.length > 0) {
  console.error(`\nDon't share it yet. ${String(problems.length)} thing(s) to fix:`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exitCode = 1;
} else {
  console.log("No personal details, keys, settings files or broken links were found.");
  console.log("NOTICE.txt names the copyright holder, on purpose.");
}
