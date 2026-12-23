import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";

// The app's release version (P16-01): `package.json` "version", which the standalone build
// copies beside the server. Read once per process. Shown to the owner in Settings → System and
// written into project bundles.

let cached: Promise<string> | null = null;

export function appVersion(): Promise<string> {
  cached ??= readFile(path.join(/*turbopackIgnore: true*/ process.cwd(), "package.json"), "utf8")
    .then((text) => {
      const version = (JSON.parse(text) as { version?: unknown }).version;
      return typeof version === "string" && version.length > 0 ? version : "unknown";
    })
    .catch(() => "unknown");
  return cached;
}
