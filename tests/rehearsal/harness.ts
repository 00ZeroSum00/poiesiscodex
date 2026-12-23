// Helpers for the production rehearsal (P16-05). Everything runs against a throwaway stack
// named poiesiscodex-rehearsal-ops<time> built from a temporary clean checkout; production,
// the dev database and every other container are never touched.
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { dockerEnv, parseEnvFile } from "../../scripts/lib/prod.ts";

let masked = 0;

/** How many times a secret had to be masked in command output (expected: never). */
export function maskedCount(): number {
  return masked;
}

export interface Result {
  code: number;
  out: string;
}

/**
 * Runs a command and collects stdout and stderr together. Output is appended to the log file,
 * never printed (it may be long); `secrets` are masked before anything is written.
 */
export function sh(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    log: string;
    input?: string;
    shell?: boolean;
    secrets?: string[];
  },
): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: options.shell ?? false,
      stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let out = "";
    child.stdout?.on("data", (chunk: Buffer) => (out += chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => (out += chunk.toString()));
    if (options.input !== undefined) child.stdin?.end(options.input);
    child.on("error", reject);
    child.on("close", (code) => {
      let clean = out;
      for (const secret of options.secrets ?? []) {
        if (secret && clean.includes(secret)) {
          masked += 1;
          clean = clean.replaceAll(secret, "***");
        }
      }
      // Arguments can carry credentials (docker exec -e); log only the command's first words.
      appendFileSync(
        options.log,
        `\n$ ${command} ${args.filter((a) => !/PASSWORD=|R_EMAIL=/.test(a)).join(" ")}\n${clean}\n[exit ${String(code ?? 1)}]\n`,
      );
      resolve({ code: code ?? 1, out: clean });
    });
  });
}

/** The values in the settings file that must never appear in output. */
export function secretsOf(settingsFile: string): string[] {
  const env = parseEnvFile(readFileSync(settingsFile, "utf8"));
  return ["POSTGRES_PASSWORD", "SESSION_SECRET", "DATA_ENCRYPTION_KEY"]
    .map((key) => env.get(key) ?? "")
    .filter(Boolean);
}

/** Environment for docker compose: the settings file wins over anything in this process. */
export function composeEnv(settingsFile: string): NodeJS.ProcessEnv {
  return dockerEnv(process.env, parseEnvFile(readFileSync(settingsFile, "utf8")).keys());
}

/** A tiny HTTP client with a cookie jar and the Origin header the app requires. */
export class Api {
  readonly base: string;
  private cookie = "";

  constructor(base: string) {
    this.base = base;
  }

  async call(pathname: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set("origin", new URL(this.base).origin);
    if (this.cookie) headers.set("cookie", this.cookie);
    const response = await fetch(this.base + pathname, { ...init, headers, redirect: "manual" });
    const set = response.headers.getSetCookie();
    if (set.length > 0) this.cookie = set.map((c) => c.split(";")[0]).join("; ");
    return response;
  }

  // The caller names the response type it expects; nothing checks it at run time.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
  async json<T>(
    pathname: string,
    method = "GET",
    body?: unknown,
    extra: Record<string, string> = {},
  ): Promise<{ status: number; body: T }> {
    const response = await this.call(pathname, {
      method,
      headers: body === undefined ? extra : { "content-type": "application/json", ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: response.status, body: parsed as T };
  }

  async text(pathname: string): Promise<{ status: number; text: string }> {
    const response = await this.call(pathname);
    return { status: response.status, text: await response.text() };
  }

  async bytes(pathname: string): Promise<{ status: number; bytes: Buffer }> {
    const response = await this.call(pathname);
    return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()) };
  }

  forget(): void {
    this.cookie = "";
  }
}

export async function waitFor(
  what: string,
  check: () => Promise<boolean>,
  timeoutMs: number,
): Promise<number> {
  const started = Date.now();
  let lastError = "";
  while (Date.now() - started < timeoutMs) {
    try {
      if (await check()) return Date.now() - started;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Timed out waiting for ${what}${lastError ? ` (${lastError})` : ""}`);
}

/** A ProseMirror document with the given paragraphs. */
export function doc(paragraphs: string[]): { type: "doc"; content: unknown[] } {
  return {
    type: "doc",
    content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
  };
}
