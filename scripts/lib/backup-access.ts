// Who besides the owner can open the backup folder (P16-07). Backups hold the whole library,
// so a folder that every account on the PC can read is worth a warning. Read-only: this
// never changes permissions; docs/OPERATIONS.md "Backup folder access" has the command.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";

/** Groups that mean "any account on this PC" (names as icacls prints them, and their SIDs). */
const BROAD = [
  { name: "Everyone", pattern: /^(everyone|\*?s-1-1-0)$/i },
  { name: "Authenticated Users", pattern: /^(nt authority\\authenticated users|\*?s-1-5-11)$/i },
  { name: "Users", pattern: /^(builtin\\users|\*?s-1-5-32-545)$/i },
  { name: "Interactive", pattern: /^(nt authority\\interactive|\*?s-1-5-4)$/i },
  { name: "Guests", pattern: /^(builtin\\guests|\*?s-1-5-32-546)$/i },
] as const;

/** Rights in an icacls entry that let someone read files (simple or specific rights). */
const READS = /^(F|M|RX|R|GR|GA|RD|MA)$/;

/**
 * The broad groups that may read `folder`, from `icacls <folder>` output (pure). Entries that
 * apply only to what is inside the folder (IO) count too: that is where the backups are.
 * Deny entries are ignored.
 */
export function broadReadersFromIcacls(output: string, folder: string): string[] {
  const found = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    let line = raw.trimEnd();
    if (line.toLowerCase().startsWith(folder.toLowerCase())) line = line.slice(folder.length);
    line = line.trim();
    const match = /^(.+?):((?:\([^)]*\))+)$/.exec(line);
    if (!match) continue;
    const principal = match[1]?.trim() ?? "";
    const groups = [...(match[2] ?? "").matchAll(/\(([^)]*)\)/g)].map((g) => g[1] ?? "");
    if (groups.includes("DENY")) continue;
    const rights = groups.flatMap((g) => g.split(","));
    if (!rights.some((r) => READS.test(r))) continue;
    const broad = BROAD.find((b) => b.pattern.test(principal));
    if (broad) found.add(broad.name);
  }
  return [...found];
}

/**
 * The broad groups that can open the backup folder on this computer; empty when only the
 * owner (and the system) can, or when it can't be told.
 */
export function broadReaders(folder: string): string[] {
  if (process.platform === "win32") {
    const result = spawnSync("icacls", [folder], { encoding: "utf8", windowsHide: true });
    if (result.status !== 0) return [];
    return broadReadersFromIcacls(result.stdout, folder);
  }
  try {
    return (statSync(folder).mode & 0o004) !== 0 ? ["Everyone"] : [];
  } catch {
    return [];
  }
}

export function backupAccessWarning(folder: string, groups: string[]): string | undefined {
  if (groups.length === 0) return undefined;
  return (
    `Warning: other accounts on this computer can open the backup folder ${folder} ` +
    `(${groups.join(", ")}). Backups contain your whole library. To allow only your own ` +
    `account, see "Backup folder access" in docs/OPERATIONS.md. The backup itself is not affected.`
  );
}
