// Fails if any installed package uses a licence outside the approved policy (FND-025, DEPENDENCIES.md).
// - Production dependencies: permissive licences only.
// - Development-only dependencies may additionally use MPL-2.0, CC-BY-4.0 or EPL-2.0
//   (used unmodified, never shipped in the app bundle).
// - Named exceptions (ADR-025) cover specific production packages whose licence is not on the
//   permissive list but is acceptable for a private deployment; each needs a reason.
// SPDX expressions: "A OR B" passes if any branch passes; "A AND B" needs every branch.
import { execFileSync } from "node:child_process";

const PERMISSIVE = new Set([
  "MIT",
  "ISC",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "0BSD",
  "CC0-1.0",
  "BlueOak-1.0.0",
  "Unlicense",
  "PostgreSQL",
]);
const DEV_ONLY_EXTRA = new Set(["MPL-2.0", "CC-BY-4.0", "EPL-2.0"]);

/** Production packages allowed by name and licence (ADR-021, ADR-025). */
const NAMED_EXCEPTIONS: { name: RegExp; licence: string; reason: string }[] = [
  {
    name: /^@fontsource(-variable)?\//,
    licence: "OFL-1.1",
    reason: "Self-hosted fonts; SIL Open Font License permits bundling with software.",
  },
  {
    name: /^@img\/sharp-/,
    licence: "Apache-2.0 AND LGPL-3.0-or-later",
    reason:
      "libvips binaries pulled in optionally by Next.js; dynamically linked, unmodified, unused (images.unoptimized).",
  },
  {
    name: /^caniuse-lite$/,
    licence: "CC-BY-4.0",
    reason: "Browser-support data used by Next.js build tooling; attribution licence for data.",
  },
];

function namedException(name: string, licence: string): boolean {
  return NAMED_EXCEPTIONS.some((rule) => rule.name.test(name) && rule.licence === licence);
}

interface LicensedPackage {
  name: string;
  versions: string[];
}
type LicenceReport = Record<string, LicensedPackage[]>;

function report(prodOnly: boolean): LicenceReport {
  const args = ["licenses", "list", "--json", ...(prodOnly ? ["--prod"] : [])];
  // Re-invoke the pnpm that is running this script (no shell, so no argument injection).
  const pnpmEntry = process.env["npm_execpath"];
  if (pnpmEntry === undefined) throw new Error("Run this through pnpm: `pnpm licenses:check`.");
  const out = execFileSync(process.execPath, [pnpmEntry, ...args], { encoding: "utf8" });
  // pnpm prints "No licenses in packages found" (not JSON) when the set is empty.
  return out.trim().startsWith("{") ? (JSON.parse(out) as LicenceReport) : {};
}

function allowed(expression: string, ok: Set<string>): boolean {
  const expr = expression.replace(/[()]/g, " ").trim();
  if (/\sOR\s/i.test(expr)) return expr.split(/\s+OR\s+/i).some((part) => allowed(part, ok));
  if (/\sAND\s/i.test(expr)) return expr.split(/\s+AND\s+/i).every((part) => allowed(part, ok));
  return ok.has(expr);
}

const prod = report(true);
const all = report(false);
const prodNames = new Set(Object.values(prod).flatMap((pkgs) => pkgs.map((p) => p.name)));
const devAllowed = new Set([...PERMISSIVE, ...DEV_ONLY_EXTRA]);

const problems: string[] = [];
let count = 0;
for (const [licence, pkgs] of Object.entries(all)) {
  for (const pkg of pkgs) {
    count++;
    const isProd = prodNames.has(pkg.name);
    if (!allowed(licence, isProd ? PERMISSIVE : devAllowed) && !namedException(pkg.name, licence)) {
      problems.push(
        `${pkg.name}@${pkg.versions.join(",")} — ${licence} (${isProd ? "production" : "dev-only"})`,
      );
    }
  }
}

const summary = Object.entries(all)
  .map(([licence, pkgs]) => `${licence}: ${pkgs.length}`)
  .join(", ");
console.log(`Checked ${count} packages (${prodNames.size} production). ${summary}`);
if (problems.length > 0) {
  console.error(`Licence policy violations:\n  ${problems.join("\n  ")}`);
  process.exit(1);
}
console.log("Licence policy: OK");
