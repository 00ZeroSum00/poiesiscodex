import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { parseServerEnv } from "@/server/env.ts";
import { createLogger } from "@/server/logging/logger.ts";

// Synthetic values only.
const good = {
  APP_URL: "http://localhost:3210",
  DATABASE_URL: "postgresql://u:synthetic-password@127.0.0.1:5434/db",
  SESSION_SECRET: "s".repeat(43),
};

describe("server configuration (FND-003)", () => {
  it("accepts a complete configuration and fills defaults", () => {
    const env = parseServerEnv(good);
    expect(env.ASSET_ROOT).toBe("./data/assets");
    expect(env.LOG_LEVEL).toBe("info");
  });

  it("refuses the .env.example placeholder and short secrets, without echoing values", () => {
    const placeholder = "__generated_by_setup__";
    expect(() =>
      parseServerEnv({ ...good, SESSION_SECRET: `${placeholder}${"x".repeat(20)}` }),
    ).toThrow(/SESSION_SECRET: still has the \.env\.example placeholder/);
    let message = "";
    try {
      parseServerEnv({ ...good, SESSION_SECRET: "short-secret-value" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/SESSION_SECRET: must be at least 32 characters/);
    expect(message).not.toContain("short-secret-value");
  });

  it("refuses a missing or non-PostgreSQL database URL", () => {
    expect(() => parseServerEnv({ ...good, DATABASE_URL: undefined })).toThrow(/DATABASE_URL/);
    expect(() => parseServerEnv({ ...good, DATABASE_URL: "mysql://x" })).toThrow(/DATABASE_URL/);
  });
});

describe("log redaction (FND-012)", () => {
  function capture(): { lines: string[]; stream: Writable } {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _encoding, done) {
        lines.push(chunk.toString());
        done();
      },
    });
    return { lines, stream };
  }

  it("redacts passwords, tokens, secrets, cookies and content wherever they appear", () => {
    const { lines, stream } = capture();
    const log = createLogger("info", stream);
    log.info(
      {
        password: "synthetic-pw-1",
        token: "synthetic-token-2",
        user: { password: "synthetic-pw-3", secret: "synthetic-secret-4" },
        headers: { cookie: "poiesis.session=synthetic-5", authorization: "Bearer synthetic-6" },
        scene: {
          content: "Synthetic manuscript sentence 7.",
          text: "Synthetic 8",
          prompt: "Synthetic 9",
        },
      },
      "probe",
    );
    expect(lines).toHaveLength(1);
    const line = lines[0] ?? "";
    for (const value of [
      "pw-1",
      "token-2",
      "pw-3",
      "secret-4",
      "synthetic-5",
      "synthetic-6",
      "sentence 7",
      "Synthetic 8",
      "Synthetic 9",
    ]) {
      expect(line).not.toContain(value);
    }
    expect(line).toContain("[redacted]");
    expect(JSON.parse(line)).toMatchObject({ app: "poiesiscodex", msg: "probe" });
  });
});
