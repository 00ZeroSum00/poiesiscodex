// Creates a local .env from .env.example with freshly generated secrets.
// - Never overwrites an existing .env. With --force, the old file is first copied to .env.bak-<time>.
// - Never prints secret values.
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const examplePath = resolve(root, ".env.example");
const envPath = resolve(root, ".env");
const force = process.argv.includes("--force");
const PLACEHOLDER = "__generated_by_setup__";

if (existsSync(envPath) && !force) {
  console.log(
    ".env already exists; left unchanged. Use `pnpm setup:env --force` to regenerate secrets.",
  );
  process.exit(0);
}
if (existsSync(envPath)) {
  const backup = `${envPath}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  copyFileSync(envPath, backup);
  console.log(`Existing .env copied to ${backup}`);
}

const secret = (bytes: number): string => randomBytes(bytes).toString("base64url");
const dbPassword = secret(24);
const generated: Record<string, string> = {
  POSTGRES_PASSWORD: dbPassword,
  SESSION_SECRET: secret(32),
  DATA_ENCRYPTION_KEY: secret(32),
};

const out = readFileSync(examplePath, "utf8")
  .split(/\r?\n/)
  .map((line) => {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (!match) return line;
    const [, key = "", value = ""] = match;
    const replacement = generated[key];
    if (replacement !== undefined) return `${key}=${replacement}`;
    if (key === "DATABASE_URL") return `${key}=${value.replace(PLACEHOLDER, dbPassword)}`;
    return line;
  });

if (out.some((line) => !line.startsWith("#") && line.includes(PLACEHOLDER))) {
  console.error("Setup failed: a placeholder was not replaced. .env was not written.");
  process.exit(1);
}

writeFileSync(envPath, out.join("\n"), { encoding: "utf8", mode: 0o600 });
console.log(`Wrote ${envPath} with new secrets (values not shown).`);
console.log("Keep DATA_ENCRYPTION_KEY in your recovery procedure, separate from backups.");
