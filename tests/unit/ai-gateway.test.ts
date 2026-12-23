import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ProviderError, redact } from "@/server/ai/errors.ts";
import { classifyAddress } from "@/server/ai/net/address.ts";
import {
  normaliseBaseUrl,
  originOf,
  resolveTarget,
  safeFetch,
  type NetworkPolicy,
} from "@/server/ai/net/safe-fetch.ts";
import { lines } from "@/server/ai/providers/lines.ts";
import { mockAdapter } from "@/server/ai/providers/mock.ts";
import { capabilitiesFromShow, ollamaAdapter } from "@/server/ai/providers/ollama.ts";
import { openAiCompatibleAdapter } from "@/server/ai/providers/openai-compatible.ts";
import {
  UNKNOWN_CAPABILITIES,
  type ChatDelta,
  type ConnectionTarget,
} from "@/server/ai/providers/types.ts";
import {
  keyFingerprint,
  openSecret,
  sealSecret,
  SecretUnreadable,
} from "@/server/ai/secret-box.ts";
import {
  FAKE_OPENAI_KEY,
  startFakeOllama,
  startFakeOpenAi,
  type FakeServer,
} from "../support/fake-providers.ts";

// Phase 7 gateway building blocks (ADR-080…082): secrets, address rules, safeFetch and the
// three adapters, against local fake servers. No real provider is contacted.

const KEY_A = Buffer.alloc(32, 1).toString("base64url");
const KEY_B = Buffer.alloc(32, 2).toString("base64url");
const binding = { workspaceId: "w-1", connectionId: "c-1" };

async function caught(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ProviderError) return error;
    throw error;
  }
  throw new Error("expected a ProviderError");
}

async function collect(stream: AsyncIterable<ChatDelta>): Promise<ChatDelta[]> {
  const out: ChatDelta[] = [];
  for await (const delta of stream) out.push(delta);
  return out;
}
const textOf = (deltas: ChatDelta[], type: "text" | "reasoning" = "text") =>
  deltas
    .filter((d): d is { type: typeof type; text: string } => d.type === type)
    .map((d) => d.text)
    .join("");

describe("secret box (ADR-080)", () => {
  it("round-trips, never contains the plain text, and uses a fresh IV each time", () => {
    const sealed = sealSecret("sk-synthetic-123", binding, KEY_A);
    expect(sealed).not.toContain("sk-synthetic");
    expect(sealed.split(".")).toHaveLength(5);
    expect(sealSecret("sk-synthetic-123", binding, KEY_A)).not.toBe(sealed);
    expect(openSecret(sealed, binding, KEY_A)).toBe("sk-synthetic-123");
  });

  it("refuses another key, another connection and tampering", () => {
    const sealed = sealSecret("sk-synthetic-123", binding, KEY_A);
    expect(() => openSecret(sealed, binding, KEY_B)).toThrow(SecretUnreadable);
    expect(() => openSecret(sealed, { ...binding, connectionId: "c-2" }, KEY_A)).toThrow(
      SecretUnreadable,
    );
    const parts = sealed.split(".");
    const body = Buffer.from(parts[4] ?? "", "base64url");
    body[0] = (body[0] ?? 0) ^ 1;
    parts[4] = body.toString("base64url");
    expect(() => openSecret(parts.join("."), binding, KEY_A)).toThrow(SecretUnreadable);
    expect(keyFingerprint(KEY_A)).not.toBe(keyFingerprint(KEY_B));
  });
});

describe("address rules (ADR-081)", () => {
  it("classifies addresses", () => {
    expect(classifyAddress("169.254.169.254")).toBe("refused");
    expect(classifyAddress("0.0.0.0")).toBe("refused");
    expect(classifyAddress("224.0.0.1")).toBe("refused");
    expect(classifyAddress("255.255.255.255")).toBe("refused");
    expect(classifyAddress("fe80::1")).toBe("refused");
    expect(classifyAddress("::")).toBe("refused");
    expect(classifyAddress("::ffff:169.254.169.254")).toBe("refused");
    expect(classifyAddress("127.0.0.1")).toBe("loopback");
    expect(classifyAddress("127.8.9.10")).toBe("loopback");
    expect(classifyAddress("::1")).toBe("loopback");
    expect(classifyAddress("::ffff:127.0.0.1")).toBe("loopback");
    expect(classifyAddress("10.1.2.3")).toBe("private");
    expect(classifyAddress("172.20.0.1")).toBe("private");
    expect(classifyAddress("192.168.65.254")).toBe("private");
    expect(classifyAddress("100.64.0.1")).toBe("private");
    expect(classifyAddress("fd00:ec2::254")).toBe("private");
    expect(classifyAddress("8.8.8.8")).toBe("public");
    expect(classifyAddress("2606:4700::1111")).toBe("public");
    expect(classifyAddress("not-an-ip")).toBe("refused");
  });

  it("normalises base URLs and refuses credentials, queries and other schemes", async () => {
    expect(normaliseBaseUrl(" http://127.0.0.1:11434/ ")).toBe("http://127.0.0.1:11434");
    expect(normaliseBaseUrl("http://LocalHost:1234/v1/")).toBe("http://localhost:1234/v1");
    for (const bad of [
      "ftp://x",
      "http://user:pw@127.0.0.1:1",
      "http://h/?a=1",
      "x",
      "file:///etc",
    ]) {
      expect((await caught(Promise.resolve().then(() => normaliseBaseUrl(bad)))).category).toBe(
        "policy",
      );
    }
    expect(originOf(new URL("https://Example.com/v1"))).toBe("https://example.com:443");
  });

  const policy: NetworkPolicy = {
    localEndpoints: new Set(["http://127.0.0.1:11434", "http://ollama.lan:11434"]),
    allowCloud: false,
  };

  it("allows local addresses only for listed endpoints", async () => {
    await expect(resolveTarget("http://127.0.0.1:11434", { policy })).resolves.toMatchObject({
      location: "local",
      address: "127.0.0.1",
    });
    expect((await caught(resolveTarget("http://127.0.0.1:5432", { policy }))).category).toBe(
      "policy",
    );
    expect((await caught(resolveTarget("http://169.254.169.254", { policy }))).category).toBe(
      "policy",
    );
    expect((await caught(resolveTarget("http://[::ffff:a9fe:a9fe]:80", { policy }))).category).toBe(
      "policy",
    );
  });

  it("checks every DNS answer and refuses mixes and metadata", async () => {
    const answers = (list: string[]) => () =>
      Promise.resolve(list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
    await expect(
      resolveTarget("http://ollama.lan:11434", { policy, resolver: answers(["192.168.1.20"]) }),
    ).resolves.toMatchObject({ location: "local", address: "192.168.1.20" });
    expect(
      (
        await caught(
          resolveTarget("http://ollama.lan:11434", {
            policy,
            resolver: answers(["192.168.1.20", "169.254.169.254"]),
          }),
        )
      ).category,
    ).toBe("policy");
    expect(
      (
        await caught(
          resolveTarget("http://ollama.lan:11434", {
            policy,
            resolver: answers(["192.168.1.20", "8.8.8.8"]),
          }),
        )
      ).category,
    ).toBe("policy");
    // A public name pointing at a local address is still local, and not listed: refused.
    expect(
      (
        await caught(
          resolveTarget("http://rebind.example:11434", {
            policy,
            resolver: answers(["127.0.0.1"]),
          }),
        )
      ).category,
    ).toBe("policy");
  });

  it("treats public addresses as cloud: switch, https and consent", async () => {
    const resolver = () => Promise.resolve([{ address: "93.184.216.34", family: 4 }]);
    expect(
      (await caught(resolveTarget("https://api.example", { policy, resolver }))).category,
    ).toBe("cloud_disabled");
    const cloud = { ...policy, allowCloud: true };
    expect(
      (await caught(resolveTarget("http://api.example", { policy: cloud, resolver }))).category,
    ).toBe("policy");
    expect(
      (
        await caught(
          resolveTarget("https://api.example", { policy: cloud, resolver, cloudConsent: false }),
        )
      ).category,
    ).toBe("consent_required");
    await expect(
      resolveTarget("https://api.example", { policy: cloud, resolver, cloudConsent: true }),
    ).resolves.toMatchObject({ location: "cloud" });
  });

  it("redacts keys and credentials from provider messages", () => {
    const out = redact(
      "Incorrect API key provided: sk-abcdefghijklmnopqrstuvwxyz at https://user:pw@host/x Bearer abc.def",
    );
    expect(out).not.toContain("abcdefghijklmnop");
    expect(out).not.toContain("user:pw");
    expect(out).not.toContain("abc.def");
  });
});

describe("safeFetch and adapters against local fake servers", () => {
  let ollama: FakeServer;
  let openai: FakeServer;
  let policy: NetworkPolicy;
  const target = (server: FakeServer, extra: Partial<ConnectionTarget> = {}): ConnectionTarget => ({
    type: "ollama",
    baseUrl: server.url,
    apiKey: null,
    timeoutMs: 10_000,
    cloudConsent: false,
    policy,
    ...extra,
  });

  beforeAll(async () => {
    ollama = await startFakeOllama();
    openai = await startFakeOpenAi();
    policy = {
      localEndpoints: new Set([originOf(new URL(ollama.url)), originOf(new URL(openai.url))]),
      allowCloud: false,
    };
  });
  afterAll(async () => {
    await ollama.close();
    await openai.close();
  });

  it("refuses redirects, unlisted ports, odd paths and closed ports", async () => {
    expect(
      (await caught(safeFetch({ baseUrl: `${ollama.url}/redirect`, path: "/api/version", policy })))
        .category,
    ).toBe("redirect");
    expect(
      (await caught(safeFetch({ baseUrl: "http://127.0.0.1:9", path: "/api/version", policy })))
        .category,
    ).toBe("policy");
    expect(
      (await caught(safeFetch({ baseUrl: ollama.url, path: "/../etc/passwd", policy }))).category,
    ).toBe("policy");
    // A path starting with "//" would name another host; it never leaves the base origin.
    expect(
      (await caught(safeFetch({ baseUrl: ollama.url, path: "//169.254.169.254/x", policy })))
        .category,
    ).toBe("policy");
    const closed = { ...policy, localEndpoints: new Set(["http://127.0.0.1:9"]) };
    expect(
      (await caught(safeFetch({ baseUrl: "http://127.0.0.1:9", path: "/", policy: closed })))
        .category,
    ).toBe("unreachable");
  });

  it("enforces the size cap and the caller's cancel", async () => {
    const big = await safeFetch({ baseUrl: ollama.url, path: "/api/tags", policy, maxBytes: 50 });
    expect((await caught(big.text())).category).toBe("too_large");
    const controller = new AbortController();
    controller.abort();
    expect(
      (
        await caught(
          safeFetch({
            baseUrl: ollama.url,
            path: "/api/version",
            policy,
            signal: controller.signal,
          }),
        )
      ).category,
    ).toBe("canceled");
  });

  it("Ollama: tests, discovers capabilities and streams with only supported options", async () => {
    await expect(ollamaAdapter.testConnection(target(ollama))).resolves.toMatchObject({
      ok: true,
      location: "local",
      detail: "Ollama 0.40.22-fake",
    });
    const models = await ollamaAdapter.listModels(target(ollama));
    expect(models.map((m) => m.modelId)).toEqual([
      "fake-small:1b",
      "fake-think:2b",
      "fake-slow:1b",
      "fake-embed:1b",
    ]);
    expect(models[0]?.capabilities).toMatchObject({
      contextWindow: 4096,
      maxOutput: null,
      reasoning: false,
      family: "llama",
      parameterSize: "1B",
      quantization: "Q4_0",
    });
    expect(models[1]?.capabilities.reasoning).toBe(true);

    ollama.received.length = 0;
    const deltas = await collect(
      ollamaAdapter.streamChat(
        target(ollama),
        {
          model: "fake-think:2b",
          messages: [{ role: "user", content: "the harbour at dusk" }],
          parameters: {
            temperature: 0.4,
            topP: 0.9,
            maxOutput: 64,
            stop: ["END"],
            reasoning: true,
          },
          capabilities: models[1]?.capabilities ?? UNKNOWN_CAPABILITIES,
        },
        new AbortController().signal,
      ),
    );
    expect(textOf(deltas)).toBe("Fake reply to: the harbour at dusk");
    expect(textOf(deltas, "reasoning")).toBe("Hmm. ");
    expect(deltas).toContainEqual({ type: "usage", inputTokens: 12, outputTokens: 7 });
    expect(deltas.at(-1)).toEqual({ type: "done", finishReason: "stop" });
    expect(ollama.received.at(-1)?.body).toEqual({
      model: "fake-think:2b",
      messages: [{ role: "user", content: "the harbour at dusk" }],
      stream: true,
      options: { temperature: 0.4, top_p: 0.9, num_predict: 64, stop: ["END"] },
      think: true,
    });
  });

  it("Ollama: reads capabilities without guessing and reports a missing model", async () => {
    expect(capabilitiesFromShow({}, {}).contextWindow).toBeNull();
    const error = await caught(
      collect(
        ollamaAdapter.streamChat(
          target(ollama),
          {
            model: "missing",
            messages: [{ role: "user", content: "x" }],
            parameters: {},
            capabilities: UNKNOWN_CAPABILITIES,
          },
          new AbortController().signal,
        ),
      ),
    );
    expect(error.category).toBe("not_found");
    expect(error.message).toContain("not found");
  });

  it("Ollama: cancelling closes the provider stream", async () => {
    const controller = new AbortController();
    const before = ollama.aborted;
    const seen: string[] = [];
    const error = await caught(
      (async () => {
        for await (const delta of ollamaAdapter.streamChat(
          target(ollama),
          {
            model: "fake-slow:1b",
            messages: [{ role: "user", content: "x" }],
            parameters: {},
            capabilities: UNKNOWN_CAPABILITIES,
          },
          controller.signal,
        )) {
          if (delta.type === "text") seen.push(delta.text);
          if (seen.length === 3) controller.abort();
        }
      })(),
    );
    expect(error.category).toBe("canceled");
    expect(seen).toHaveLength(3);
    await expect.poll(() => ollama.aborted).toBe(before + 1);
  });

  it("OpenAI-compatible: key as a header, models, SSE stream, refused key redacted", async () => {
    const oa = target(openai, {
      type: "openai_compatible",
      baseUrl: `${openai.url}/v1`,
      apiKey: FAKE_OPENAI_KEY,
    });
    await expect(openAiCompatibleAdapter.testConnection(oa)).resolves.toMatchObject({ ok: true });
    const models = await openAiCompatibleAdapter.listModels(oa);
    expect(models.map((m) => m.modelId)).toEqual(["fake-oa-1", "fake-oa-2"]);
    expect(models[0]?.capabilities.contextWindow).toBeNull();
    const deltas = await collect(
      openAiCompatibleAdapter.streamChat(
        oa,
        {
          model: "fake-oa-1",
          messages: [{ role: "user", content: "grey water" }],
          parameters: { temperature: 1, maxOutput: 20, reasoning: true },
          capabilities: UNKNOWN_CAPABILITIES,
        },
        new AbortController().signal,
      ),
    );
    expect(textOf(deltas)).toBe("OA reply to: grey water");
    expect(deltas).toContainEqual({ type: "usage", inputTokens: 9, outputTokens: 5 });
    expect(openai.received.at(-1)?.body).toEqual({
      model: "fake-oa-1",
      messages: [{ role: "user", content: "grey water" }],
      stream: true,
      temperature: 1,
      max_tokens: 20,
    });
    expect(openAiCompatibleAdapter.supportedParameters(UNKNOWN_CAPABILITIES)).not.toContain(
      "reasoning",
    );
    const refused = await caught(
      openAiCompatibleAdapter.testConnection({ ...oa, apiKey: "wrong" }),
    );
    expect(refused.category).toBe("auth");
    expect(refused.message).not.toContain("abcdefghijklmnop");
  });

  it("mock: deterministic echo, failure and cancel", async () => {
    const mock = target(ollama, { type: "mock" });
    const chat = (model: string) => ({
      model,
      messages: [{ role: "user" as const, content: "one two" }],
      parameters: {},
      capabilities: UNKNOWN_CAPABILITIES,
    });
    const echo = await collect(
      mockAdapter.streamChat(mock, chat("echo"), new AbortController().signal),
    );
    expect(textOf(echo)).toBe("Echo: one two");
    expect(
      textOf(
        await collect(mockAdapter.streamChat(mock, chat("echo"), new AbortController().signal)),
      ),
    ).toBe("Echo: one two");
    expect(
      (
        await caught(
          collect(mockAdapter.streamChat(mock, chat("fail"), new AbortController().signal)),
        )
      ).category,
    ).toBe("provider_error");
    const controller = new AbortController();
    setTimeout(() => {
      controller.abort();
    }, 400);
    expect(
      (await caught(collect(mockAdapter.streamChat(mock, chat("slow"), controller.signal))))
        .category,
    ).toBe("canceled");
  });

  it("splits lines across chunk and character boundaries", async () => {
    const bytes = Buffer.from("é1\nline two\r\nlast", "utf8");
    async function* chunks() {
      for (const byte of bytes) {
        await Promise.resolve();
        yield Buffer.from([byte]);
      }
    }
    const out: string[] = [];
    for await (const line of lines(chunks())) out.push(line);
    expect(out).toEqual(["é1", "line two", "last"]);
  });
});
