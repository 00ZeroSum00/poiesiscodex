// Where an installation's backups go (ADR-153): given, asked for, or suggested.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import {
  BACKUP_FOLDER_NAME,
  ProdError,
  backupDirProblem,
  defaultBackupDir,
  typedFolder,
  type ProdTarget,
} from "./prod.ts";

/**
 * People name a place; the folder for the backups is made inside it (owner, 2026-12-24). A path
 * that already leads to or into a backup folder is meant as it is. Rehearsals say exactly where.
 */
export function backupFolderIn(place: string, target: ProdTarget): string {
  const named = place
    .split(/[\\/]/)
    .some((part) => part.toLowerCase() === BACKUP_FOLDER_NAME.toLowerCase());
  return target.rehearsal || named || !path.isAbsolute(place)
    ? place
    : path.join(place, BACKUP_FOLDER_NAME);
}

type Terminal = { input: NodeJS.ReadableStream; output: NodeJS.WritableStream } | undefined;

/** Why backups can't be written to this folder, or undefined. Creates it if needed. */
function folderProblem(dir: string, target: ProdTarget): string | undefined {
  const problem = backupDirProblem(dir, target);
  if (problem) return problem;
  const probe = path.join(dir, `.poiesis-write-test-${process.pid}`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(probe, "");
    rmSync(probe);
    return undefined;
  } catch (error) {
    return `Can't write to ${dir} (${error instanceof Error ? error.message : String(error)})`;
  }
}

/** The folder given with --backup-dir, or asked for, or the suggested one without a terminal. */
export async function chooseBackupDir(
  target: ProdTarget,
  given: string | undefined,
  terminal: Terminal = process.stdin.isTTY && process.stdout.isTTY
    ? { input: process.stdin, output: process.stdout }
    : undefined,
  suggested = defaultBackupDir(target),
): Promise<string> {
  const ask = given === undefined && !target.rehearsal && terminal !== undefined;
  if (!ask) {
    const dir = given === undefined ? suggested : backupFolderIn(typedFolder(given), target);
    const problem = folderProblem(dir, target);
    if (problem) throw new ProdError(`${problem}. Nothing was installed.`);
    return dir;
  }
  const say = (text: string) => {
    terminal.output.write(`${text}\n`);
  };
  say("\n» Choosing where backups go");
  say("  Name a place, such as your Documents folder. PoiesisCodex makes a folder named");
  say(`  ${BACKUP_FOLDER_NAME} there. Another drive than the one Docker uses is safest.`);
  const prompt = createInterface(terminal);
  let closed = false;
  // Ctrl+C or Ctrl+D while it asks: stop, instead of ending silently half-way.
  const stopped = new Promise<never>((_, reject) => {
    prompt.once("close", () => {
      if (!closed) reject(new ProdError("No backup folder was chosen. Nothing was installed."));
    });
  });
  try {
    for (;;) {
      const typed = typedFolder(
        await Promise.race([prompt.question(`  Place [${path.dirname(suggested)}]: `), stopped]),
      );
      const folder = typed ? backupFolderIn(typed, target) : suggested;
      const problem = folderProblem(folder, target);
      if (!problem) return folder;
      say(`  ${problem}. Choose another place.`);
    }
  } finally {
    closed = true;
    prompt.close();
  }
}
