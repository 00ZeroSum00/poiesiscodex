// A throwaway production stack for the opt-in rehearsal suites (P16-05 operations, P16-06
// benchmark): a clean checkout of the working tree, a poiesiscodex-rehearsal-<name><time>
// Compose project with its own settings file and port, and the commands to drive and remove
// it. Never touches production, the dev database or other containers.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { isRehearsalProject, parseEnvFile } from "../../scripts/lib/prod.ts";
import { Api, composeEnv, secretsOf, sh, type Result } from "./harness.ts";

export const repo = path.resolve(import.meta.dirname, "../..");

export function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => {
      resolve(false);
    });
    server.listen(port, "127.0.0.1", () => {
      server.close(() => {
        resolve(true);
      });
    });
  });
}

export class Rehearsal {
  readonly stamp: string;
  readonly project: string;
  readonly port: number;
  readonly work: string;
  readonly checkout: string;
  readonly settings: string;
  readonly log: string;
  readonly base: string;
  readonly email = "rehearsal.owner@example.test";
  /** Changes when a rehearsal changes or resets it (P18-07). */
  password = `Rehearsal-${randomBytes(12).toString("hex")}`;
  readonly api: Api;
  /** Versions whose images this rehearsal built, removed at the end. */
  readonly versions = new Set<string>();
  private readonly checkouts: string[] = [];

  constructor(name: string, port: number) {
    this.stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").toLowerCase();
    this.project = `poiesiscodex-rehearsal-${name}${this.stamp}`;
    if (!isRehearsalProject(this.project)) throw new Error("not a rehearsal project name");
    this.port = port;
    this.work = path.join(tmpdir(), `poiesis-rehearsal-${this.stamp}`);
    this.checkout = path.join(this.work, "checkout");
    this.settings = path.join(this.work, `.env.${this.project}`);
    this.log = path.join(this.work, "rehearsal.log");
    this.base = `http://localhost:${String(port)}`;
    this.api = new Api(this.base);
    mkdirSync(this.work, { recursive: true });
    writeFileSync(this.log, `Rehearsal ${this.project}\n`);
  }

  get target(): string[] {
    return ["--project", this.project, "--port", String(this.port), "--settings", this.settings];
  }

  private secrets(): string[] {
    return existsSync(this.settings)
      ? [...secretsOf(this.settings), this.password]
      : [this.password];
  }

  compose(extraFiles: string[] = [], dir = this.checkout): string[] {
    return [
      "compose",
      "-p",
      this.project,
      "--env-file",
      this.settings,
      "-f",
      path.join(dir, "compose.yaml"),
      ...extraFiles.flatMap((f) => ["-f", f]),
    ];
  }

  async docker(args: string[], allowFail = false): Promise<Result> {
    const result = await sh("docker", args, {
      log: this.log,
      env: existsSync(this.settings) ? composeEnv(this.settings) : process.env,
      secrets: this.secrets(),
    });
    if (!allowFail && result.code !== 0) {
      throw new Error(`docker ${args.slice(0, 6).join(" ")} … failed:\n${result.out.slice(-2000)}`);
    }
    return result;
  }

  /**
   * Runs a command without logging or masking its output, for checks that look for secrets
   * in it (the caller compares in memory and reports only whether one was found).
   */
  raw(command: string, args: string[], input?: string): { code: number; out: string } {
    const result = spawnSync(command, args, {
      env: existsSync(this.settings) ? composeEnv(this.settings) : process.env,
      encoding: "utf8",
      maxBuffer: 512 * 1024 * 1024,
      windowsHide: true,
      ...(input === undefined ? {} : { input }),
    });
    return { code: result.status ?? 1, out: `${result.stdout}${result.stderr}` };
  }

  /** Runs a documented pnpm command in a checkout (the way the owner runs it). */
  pnpm(dir: string, args: string[]): Promise<Result> {
    return sh("pnpm.cmd", args, { cwd: dir, log: this.log, shell: true, secrets: this.secrets() });
  }

  async psql(sql: string): Promise<string> {
    const env = parseEnvFile(readFileSync(this.settings, "utf8"));
    const result = await this.docker([
      ...this.compose(),
      "exec",
      "-T",
      "db",
      "psql",
      "-X",
      "-At",
      "-U",
      env.get("POSTGRES_USER") ?? "",
      "-d",
      env.get("POSTGRES_DB") ?? "",
      "-c",
      sql,
    ]);
    return result.out.trim();
  }

  /** Runs SQL of any length, too long for a command line, in one transaction. */
  load(sql: string): void {
    const env = parseEnvFile(readFileSync(this.settings, "utf8"));
    const [user, name] = [env.get("POSTGRES_USER") ?? "", env.get("POSTGRES_DB") ?? ""];
    const result = this.raw(
      "docker",
      [
        ...this.compose(),
        ...["exec", "-T", "db", "psql", "-X", "-q", "-1", "-v", "ON_ERROR_STOP=1"],
        ...["-U", user, "-d", name],
      ],
      sql,
    );
    if (result.code !== 0) throw new Error(`loading SQL failed:\n${result.out.slice(-800)}`);
  }

  async ready(): Promise<number> {
    return (await fetch(`${this.base}/api/ready`).catch(() => null))?.status ?? 0;
  }

  /** A commit of the working tree (tracked and new files), without touching HEAD or the index. */
  async workingTreeCommit(): Promise<string> {
    const index = path.join(this.work, "index");
    const env = { ...process.env, GIT_INDEX_FILE: index };
    for (const args of [
      ["read-tree", "HEAD"],
      ["add", "-A"],
    ]) {
      const r = await sh("git", args, { cwd: repo, env, log: this.log });
      if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed`);
    }
    const tree = (await sh("git", ["write-tree"], { cwd: repo, env, log: this.log })).out.trim();
    const commit = (
      await sh("git", ["commit-tree", tree, "-p", "HEAD", "-m", "rehearsal"], {
        cwd: repo,
        log: this.log,
      })
    ).out.trim();
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error("could not make the rehearsal commit");
    return commit;
  }

  /** A clean checkout of a commit in a folder, removed at the end. */
  async checkOutCommit(commit: string, dir: string): Promise<void> {
    const r = await sh("git", ["worktree", "add", "--detach", dir, commit], {
      cwd: repo,
      log: this.log,
    });
    if (r.code !== 0) throw new Error(`git worktree add ${dir} failed`);
    this.checkouts.push(dir);
  }

  /** Checks out the working tree into `this.checkout` and the given extra folders. */
  async checkOut(extra: string[] = []): Promise<void> {
    const commit = await this.workingTreeCommit();
    for (const dir of [this.checkout, ...extra]) await this.checkOutCommit(commit, dir);
  }

  version(dir = this.checkout): string {
    return (JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { version: string })
      .version;
  }

  /** pnpm install, prod:setup, the owner account and a signed-in API client. */
  async install(): Promise<{ setup: Result }> {
    const install = await this.pnpm(this.checkout, ["install", "--frozen-lockfile"]);
    if (install.code !== 0) throw new Error(`pnpm install failed:\n${install.out.slice(-1500)}`);
    this.versions.add(this.version());
    const setup = await this.pnpm(this.checkout, ["prod:setup", "--", ...this.target]);
    if (setup.code !== 0) throw new Error(`prod:setup failed:\n${setup.out.slice(-1500)}`);
    const token = await this.pnpm(this.checkout, [
      "prod:owner-token",
      "--",
      ...this.target,
      "--json",
    ]);
    const value = /"token":"([^"]+)"/.exec(token.out)?.[1];
    if (!value) throw new Error("no setup token");
    const created = await this.api.json("/api/v1/setup", "POST", {
      token: value,
      name: "Rehearsal Owner",
      email: this.email,
      password: this.password,
    });
    if (created.status !== 201) throw new Error(`owner setup answered ${String(created.status)}`);
    await this.signIn();
    return { setup };
  }

  async signIn(): Promise<void> {
    this.api.forget();
    const r = await this.api.json("/api/auth/sign-in/email", "POST", {
      email: this.email,
      password: this.password,
    });
    if (r.status !== 200) throw new Error(`sign-in answered ${String(r.status)}`);
  }

  /** Removes only this rehearsal's project, images, checkouts and folder. */
  async teardown(): Promise<void> {
    if (process.env.REHEARSAL_KEEP === "1") {
      console.warn(`Kept for inspection: ${this.project}, ${this.work}`);
      return;
    }
    if (existsSync(this.settings)) {
      await this.docker(
        [...this.compose(), "--profile", "backup", "--profile", "recover", "down", "-v"],
        true,
      );
    }
    for (const version of this.versions) {
      for (const image of [
        "poiesiscodex-rehearsal",
        "poiesiscodex-rehearsal-migrate",
        "poiesiscodex-rehearsal-backup",
      ]) {
        await sh("docker", ["image", "rm", `${image}:${version}`], { log: this.log });
      }
    }
    for (const dir of this.checkouts) {
      if (existsSync(dir))
        await sh("git", ["worktree", "remove", "--force", dir], { cwd: repo, log: this.log });
    }
    await rm(this.work, { recursive: true, force: true, maxRetries: 3 });
    spawnSync("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" });
  }
}
