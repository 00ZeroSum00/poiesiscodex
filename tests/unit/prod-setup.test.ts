// Production setup rules (P16-02, ADR-133): which stacks the scripts may touch, how the
// settings file is written, and that secrets never leave it.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  PROD_ENV_FILE,
  ProdError,
  appVersion,
  backupDirProblem,
  composeArgs,
  dockerEnv,
  envFileProblems,
  envTargetProblems,
  generateSecrets,
  parseEnvFile,
  parseProdArgs,
  renderEnvFile,
  scriptCommand,
  setEnvValue,
  typedFolder,
} from "../../scripts/lib/prod.ts";

const root = path.resolve(import.meta.dirname, "../..");
const example = readFileSync(path.join(root, ".env.production.example"), "utf8");
const rehearsalArgs = [
  "--project",
  "poiesiscodex-rehearsal-t1",
  "--port",
  "3231",
  "--settings",
  "tmp/.env.rehearsal",
];

describe("which stack the production scripts target", () => {
  it("targets production by default, on 3230 with .env.production", () => {
    const target = parseProdArgs([], root);
    expect(target).toMatchObject({
      project: "poiesiscodex",
      port: 3230,
      image: "poiesiscodex",
      rehearsal: false,
    });
    expect(target.envFile).toBe(path.join(root, PROD_ENV_FILE));
  });

  it("accepts a rehearsal with its own name, port, images and env file", () => {
    const target = parseProdArgs(rehearsalArgs, root);
    expect(target).toMatchObject({
      project: "poiesiscodex-rehearsal-t1",
      port: 3231,
      image: "poiesiscodex-rehearsal",
      rehearsal: true,
    });
    expect(
      parseProdArgs(["--project=poiesiscodex-rehearsal-t1", "--port=3232", "--settings=x"], root)
        .port,
    ).toBe(3232);
  });

  it("refuses anything that could reach production or other services", () => {
    const refused = [
      ["--project", "another-project"],
      ["--project", "poiesiscodex-dev"],
      ["--project", "poiesiscodex-rehearsal-"],
      ["--project", "poiesiscodex-rehearsal-X"],
      ["--port", "3231"],
      ["--settings", ".env"],
      ["--project", "poiesiscodex-rehearsal-a", "--port", "3230", "--settings", "x"],
      ["--project", "poiesiscodex-rehearsal-a", "--port", "3231", "--settings", ".env.production"],
      ["--project", "poiesiscodex-rehearsal-a", "--port", "5434", "--settings", "x"],
      ["--project", "poiesiscodex-rehearsal-a", "--port", "11434", "--settings", "x"],
      ["--project", "poiesiscodex-rehearsal-a", "--port", "80", "--settings", "x"],
      ["--project", "poiesiscodex-rehearsal-a", "--settings", "x"],
      ["--project", "poiesiscodex-rehearsal-a", "--port", "3231"],
      ["--force"],
    ];
    for (const args of refused) {
      expect(() => parseProdArgs(args, root), args.join(" ")).toThrow(ProdError);
    }
  });

  it("always passes an explicit project and env file to compose", () => {
    const target = parseProdArgs(rehearsalArgs, root);
    const args = composeArgs(target, root);
    expect(args.slice(0, 5)).toEqual([
      "compose",
      "-p",
      "poiesiscodex-rehearsal-t1",
      "--env-file",
      target.envFile,
    ]);
    expect(args).toContain(path.join(root, "compose.yaml"));
  });
});

describe("the production settings file", () => {
  const secrets = generateSecrets();

  it("fills every placeholder with fresh secrets and the target's names", () => {
    const target = parseProdArgs([], root);
    const text = renderEnvFile(example, target, "1.2.3-rc.4", secrets);
    const env = parseEnvFile(text);
    expect(envFileProblems(env)).toEqual([]);
    expect(envTargetProblems(env, target)).toEqual([]);
    expect(env.get("POIESIS_VERSION")).toBe("1.2.3-rc.4");
    expect(env.get("APP_URL")).toBe("http://localhost:3230");
    expect(env.get("ALLOW_CLOUD_AI")).toBe("false");
    expect(Buffer.from(env.get("DATA_ENCRYPTION_KEY") ?? "", "base64url")).toHaveLength(32);
    expect(
      new Set([secrets.POSTGRES_PASSWORD, secrets.SESSION_SECRET, secrets.DATA_ENCRYPTION_KEY])
        .size,
    ).toBe(3);
    expect(text).not.toContain("__generated_by_setup__");
    expect(text).not.toContain("__set_by_setup__");
    // Comments are kept.
    expect(text).toContain("Keep a copy of the finished .env.production");
  });

  it("generates different secrets each time", () => {
    expect(generateSecrets().SESSION_SECRET).not.toBe(generateSecrets().SESSION_SECRET);
  });

  it("refuses to produce a file with a placeholder left", () => {
    const broken = example.replace(
      "SESSION_SECRET=__generated_by_setup__",
      "SESSION_SECRET_OLD=__generated_by_setup__",
    );
    expect(() => renderEnvFile(broken, parseProdArgs([], root), "1.0.0", secrets)).toThrow(
      /SESSION_SECRET is missing/,
    );
  });

  it("names problems by key only, never by value", () => {
    const env = new Map([
      ["POSTGRES_PASSWORD", "short-secret-value"],
      ["DATA_ENCRYPTION_KEY", "x".repeat(40)],
      ["SESSION_SECRET", "__generated_by_setup__"],
    ]);
    const problems = envFileProblems(env).join("; ");
    expect(problems).toContain("POSTGRES_PASSWORD is too short");
    expect(problems).toContain("DATA_ENCRYPTION_KEY is not 32 bytes");
    expect(problems).toContain("SESSION_SECRET still has a placeholder");
    expect(problems).toContain("APP_URL is missing");
    expect(problems).not.toContain("short-secret-value");
    expect(problems).not.toContain("xxxx");
  });

  it("notices a settings file from another stack", () => {
    const text = renderEnvFile(example, parseProdArgs(rehearsalArgs, root), "1.0.0", secrets);
    const problems = envTargetProblems(parseEnvFile(text), parseProdArgs([], root));
    expect(problems).toHaveLength(3);
  });

  it("changes only the version line when the version is set", () => {
    const text = renderEnvFile(example, parseProdArgs([], root), "1.0.0", secrets);
    const next = setEnvValue(text, "POIESIS_VERSION", "1.0.1");
    expect(next.split("\n").filter((line, i) => line !== text.split("\n")[i])).toEqual([
      "POIESIS_VERSION=1.0.1",
    ]);
    expect(() => setEnvValue(text, "NOT_THERE", "1")).toThrow(ProdError);
  });

  it("keeps shell variables from overriding the settings file", () => {
    const env = dockerEnv(
      { PATH: "/bin", POSTGRES_PASSWORD: "from-shell", COMPOSE_FILE: "other.yaml", APP_PORT: "1" },
      ["POSTGRES_PASSWORD", "APP_PORT"],
    );
    expect(env).toEqual({ PATH: "/bin" });
  });

  it("keeps rehearsal backups away from the real backup folder", () => {
    const prod = parseProdArgs([], root);
    const rehearsal = parseProdArgs(rehearsalArgs, root);
    const prodEnv = parseEnvFile(renderEnvFile(example, prod, "1.0.0", secrets));
    const rehearsalEnv = parseEnvFile(renderEnvFile(example, rehearsal, "1.0.0", secrets));
    expect(prodEnv.get("BACKUP_DIR")).toBe(
      `${homedir().replaceAll("\\", "/")}/PoiesisCodexBackups`,
    );
    expect(rehearsalEnv.get("BACKUP_DIR")).toBe(
      path.join(root, "tmp", "backups-poiesiscodex-rehearsal-t1").replaceAll("\\", "/"),
    );
    expect(envTargetProblems(rehearsalEnv, rehearsal)).toEqual([]);
    for (const dir of [
      "D:/PoiesisCodexBackups",
      "D:/PoiesisCodexBackups/production",
      "d:\\poiesiscodexbackups\\x",
      path.join(homedir(), "PoiesisCodexBackups"),
    ]) {
      expect(backupDirProblem(dir, rehearsal), dir).toMatch(/real backups/);
    }
    expect(backupDirProblem("D:/PoiesisCodexBackupsOther", rehearsal)).toBeUndefined();
    expect(backupDirProblem("D:/PoiesisCodexBackups/production", prod)).toBeUndefined();
    expect(backupDirProblem("backups", prod)).toMatch(/full path/);
    const moved = new Map(rehearsalEnv).set("BACKUP_DIR", "D:/PoiesisCodexBackups/production");
    expect(envTargetProblems(moved, rehearsal)).toHaveLength(1);
  });

  it("writes the chosen backup folder, and refuses paths Compose would misread (ADR-153)", () => {
    const prod = parseProdArgs([], root);
    const env = parseEnvFile(renderEnvFile(example, prod, "1.0.0", secrets, "E:\\My Books\\safe"));
    expect(env.get("BACKUP_DIR")).toBe("E:/My Books/safe");
    const base = path.join(homedir(), "x");
    expect(backupDirProblem(`${base} y`, prod)).toBeUndefined();
    for (const bad of ["$HOME", "a #b", 'a"b', "a'b"]) {
      expect(backupDirProblem(`${base}${bad}`, prod), bad).toMatch(/can't contain/);
    }
  });

  it("reads a typed folder with quotes or a tilde", () => {
    const home = path.resolve("/home/ada");
    expect(typedFolder(' "D:/My Books" ', home)).toBe("D:/My Books");
    expect(typedFolder("~/books", home)).toBe(path.join(home, "books"));
    expect(typedFolder("~", home)).toBe(home);
    expect(typedFolder("", home)).toBe("");
  });

  it("names commands the way the script was started", () => {
    const pnpm = { npm_lifecycle_event: "prod:setup" };
    expect(scriptCommand("prod:owner-token", pnpm, "win32")).toBe("pnpm.cmd prod:owner-token");
    expect(scriptCommand("prod:owner-token", pnpm, "darwin")).toBe("pnpm prod:owner-token");
    expect(scriptCommand("prod:owner-token", {}, "win32")).toBe("node scripts/prod-owner-token.ts");
  });

  it("reads the app version from package.json", () => {
    expect(appVersion(root)).toMatch(/^\d+\.\d+\.\d+/);
  });
});

/** One service's lines in compose.yaml, up to the next top-level or service key. */
function serviceBlock(compose: string, service: string): string {
  const lines = compose.split(/\r?\n/);
  const start = lines.indexOf(`  ${service}:`);
  expect(start, service).toBeGreaterThan(-1);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {0,2}\S/.test(line));
  return rest.slice(0, end === -1 ? undefined : end).join("\n");
}

/** Packages a script loads, following its own files (type-only imports load nothing). */
function packagesOf(file: string, seen = new Set<string>()): string[] {
  if (seen.has(file)) return [];
  seen.add(file);
  const text = readFileSync(file, "utf8");
  return [...text.matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+"([^"]+)";/gm)].flatMap(
    ([, from = ""]) => {
      if (from.startsWith("node:")) return [];
      if (from.startsWith(".")) return packagesOf(path.resolve(path.dirname(file), from), seen);
      return [`${path.basename(file)}: ${from}`];
    },
  );
}

describe("installing with Docker and Node.js only (ADR-153)", () => {
  it.each(["setup", "owner-token", "reset-password", "backup", "upgrade", "recover"])(
    "prod-%s starts without the project's packages",
    (name) => {
      expect(packagesOf(path.join(root, "scripts", `prod-${name}.ts`))).toEqual([]);
    },
  );

  it("would notice a package", () => {
    expect(packagesOf(path.join(root, "scripts/restore.ts"))).toEqual(["restore.ts: pg"]);
  });
});

describe("the production stack files", () => {
  const compose = readFileSync(path.join(root, "compose.yaml"), "utf8");
  const dockerfile = readFileSync(path.join(root, "Dockerfile"), "utf8");

  it("binds the app to 127.0.0.1 only and gives the database no host port", () => {
    expect(compose).toContain('"127.0.0.1:${APP_PORT:-3230}:3000"');
    expect(compose).not.toMatch(/APP_BIND/);
    expect(serviceBlock(compose, "db")).not.toMatch(/ports:/);
    expect(serviceBlock(compose, "migrate")).not.toMatch(/ports:/);
    expect(compose).toMatch(/internal: \{ internal: true \}/);
  });

  it("pins base images by digest and tags built images with the version", () => {
    expect(compose).toMatch(/image: postgres:18\.7-bookworm@sha256:[0-9a-f]{64}/);
    expect(dockerfile).toMatch(/ARG NODE_IMAGE=node:26\.15\.0-bookworm-slim@sha256:[0-9a-f]{64}/);
    expect(compose).toContain(
      "image: ${POIESIS_IMAGE:-poiesiscodex}:${POIESIS_VERSION:?set in env file}",
    );
    expect(dockerfile).toContain("pnpm install --frozen-lockfile");
  });

  it("limits every service and rotates its logs", () => {
    for (const service of ["db", "migrate", "app", "backup"]) {
      const block = serviceBlock(compose, service);
      expect(block, service).toContain('security_opt: ["no-new-privileges:true"]');
      expect(block, service).toContain("read_only: true");
      expect(block, service).toContain("cap_drop: [ALL]");
      expect(block, service).toMatch(/mem_limit: \d+[mg]/);
      expect(block, service).toMatch(/pids_limit: \d+/);
      expect(block, service).toContain("logging: *logging");
    }
    expect(compose).toContain('options: { max-size: "10m", max-file: "5" }');
  });

  it("starts with Docker even after being stopped by hand; one-shot services never do", () => {
    for (const service of ["db", "app"]) {
      expect(serviceBlock(compose, service), service).toMatch(/^\s+restart: always$/m);
    }
    for (const service of ["migrate", "backup", "recover"]) {
      expect(serviceBlock(compose, service), service).toMatch(/^\s+restart: "no"$/m);
    }
  });

  it("runs backups on demand only, reading stored files read-only (P16-03)", () => {
    const backup = serviceBlock(compose, "backup");
    expect(backup).toContain('profiles: ["backup"]');
    expect(backup).toContain('restart: "no"');
    expect(backup).not.toMatch(/ports:/);
    expect(backup).toContain("networks: [internal]");
    expect(backup).toMatch(/source: assets\s+target: \/data\/assets\s+read_only: true/);
    expect(backup).toMatch(
      /source: \$\{BACKUP_DIR:\?set in env file\}\s+target: \/backups\s+bind: \{ create_host_path: false \}/,
    );
    expect(dockerfile).toMatch(/ARG POSTGRES_IMAGE=postgres:18\.7-bookworm@sha256:[0-9a-f]{64}/);
    // The backup image uses the same PostgreSQL build as the database.
    const pinned = /postgres:18\.7-bookworm@sha256:([0-9a-f]{64})/;
    expect(pinned.exec(dockerfile)?.[1]).toBe(pinned.exec(compose)?.[1]);
  });

  it("never passes a secret as a build argument", () => {
    for (const match of compose.matchAll(/args: \{([^}]*)\}/g)) {
      expect(match[1]).not.toMatch(/PASSWORD|SECRET|KEY/);
    }
    expect(dockerfile).not.toMatch(/ARG [A-Z_]*(PASSWORD|SECRET|KEY)/);
  });

  it("keeps the generated settings file out of Git and out of the image", () => {
    const gitignore = readFileSync(path.join(root, ".gitignore"), "utf8");
    const dockerignore = readFileSync(path.join(root, ".dockerignore"), "utf8");
    expect(gitignore).toMatch(/^\.env\.\*$/m);
    expect(gitignore).toMatch(/^!\.env\.production\.example$/m);
    expect(dockerignore).toMatch(/^\.env\.\*$/m);
  });
});
