import http from "node:http";
import type { AddressInfo } from "node:net";
import { mockVector } from "@/server/ai/providers/mock-meaning.ts";

// Local stand-ins for an Ollama server and an OpenAI-compatible server (Phase 7 tests).
// They speak just enough of each wire format and record what they receive, so tests can
// check exactly what the gateway sent. Synthetic data only; nothing leaves 127.0.0.1.

export interface FakeServer {
  url: string;
  port: number;
  /** JSON bodies received, in order, with their path and authorization header. */
  received: { path: string; body: unknown; authorization: string | undefined }[];
  /** Streams the client closed before the server finished. */
  aborted: number;
  close(): Promise<void>;
}

function readBody(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve) => {
    const parts: Buffer[] = [];
    req.on("data", (chunk: Buffer) => parts.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(parts).toString("utf8");
      try {
        resolve(text ? (JSON.parse(text) as unknown) : null);
      } catch {
        resolve(text);
      }
    });
  });
}

const lastUser = (body: unknown): string => {
  const messages = (body as { messages?: { role: string; content: string }[] }).messages ?? [];
  return [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
};

async function listen(
  port: number,
  handler: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    server: FakeServer,
  ) => Promise<void>,
): Promise<FakeServer> {
  const fake: FakeServer = {
    url: "",
    port: 0,
    received: [],
    aborted: 0,
    close: () => Promise.resolve(),
  };
  const server = http.createServer((req, res) => {
    void handler(req, res, fake).catch(() => {
      res.destroy();
    });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  fake.port = address.port;
  fake.url = `http://127.0.0.1:${String(address.port)}`;
  fake.close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => {
        resolve();
      });
    });
  return fake;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Streams words until done or the client goes away; counts early disconnects. */
async function streamWords(
  res: http.ServerResponse,
  fake: FakeServer,
  words: string[],
  delayMs: number,
  write: (word: string) => string,
  end: () => string,
) {
  const state = { closed: false };
  res.on("close", () => {
    if (!res.writableEnded) {
      state.closed = true;
      fake.aborted++;
    }
  });
  for (const word of words) {
    if (state.closed) return;
    res.write(write(word));
    await sleep(delayMs);
  }
  if (!state.closed) res.end(end());
}

export function startFakeOllama(port = 0): Promise<FakeServer> {
  return listen(port, async (req, res, fake) => {
    const body = req.method === "POST" ? await readBody(req) : null;
    fake.received.push({ path: req.url ?? "", body, authorization: req.headers.authorization });
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    switch (req.url) {
      case "/api/version":
        json(200, { version: "0.40.22-fake" });
        return;
      case "/api/tags":
        json(200, {
          models: [
            {
              name: "fake-small:1b",
              details: { family: "llama", parameter_size: "1B", quantization_level: "Q4_0" },
            },
            { name: "fake-think:2b", details: { family: "qwen", parameter_size: "2B" } },
            { name: "fake-slow:1b", details: {} },
            { name: "fake-embed:1b", details: {} },
          ],
        });
        return;
      case "/api/show": {
        const model = (body as { model?: string }).model ?? "";
        json(200, {
          details: {},
          model_info: { "general.architecture": "llama", "llama.context_length": 4096 },
          capabilities: model.startsWith("fake-embed")
            ? ["embedding"]
            : model.startsWith("fake-think")
              ? ["completion", "thinking"]
              : ["completion"],
        });
        return;
      }
      case "/api/chat": {
        const model = (body as { model?: string }).model ?? "";
        if (model === "missing") {
          json(404, { error: `model '${model}' not found` });
          return;
        }
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        const slow = model.startsWith("fake-slow");
        const words = slow
          ? Array.from({ length: 400 }, (_, i) => `w${String(i)} `)
          : `Fake reply to: ${lastUser(body)}`.split(/(?<=\s)/);
        if (model.startsWith("fake-think")) {
          res.write(
            `${JSON.stringify({ message: { role: "assistant", content: "", thinking: "Hmm. " } })}\n`,
          );
        }
        await streamWords(
          res,
          fake,
          words,
          slow ? 50 : 2,
          (word) =>
            `${JSON.stringify({ message: { role: "assistant", content: word }, done: false })}\n`,
          () =>
            `${JSON.stringify({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop", prompt_eval_count: 12, eval_count: words.length })}\n`,
        );
        return;
      }
      case "/api/embed": {
        const { input } = body as { input: string[] };
        json(200, { model: "fake-embed:1b", embeddings: input.map((text) => mockVector(text)) });
        return;
      }
      case "/redirect/api/version":
        res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data" });
        res.end();
        return;
      default:
        json(404, { error: "not found" });
    }
  });
}

export const FAKE_OPENAI_KEY = "test-key-not-real-0001";

export function startFakeOpenAi(port = 0): Promise<FakeServer> {
  return listen(port, async (req, res, fake) => {
    const body = req.method === "POST" ? await readBody(req) : null;
    fake.received.push({ path: req.url ?? "", body, authorization: req.headers.authorization });
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.headers.authorization !== `Bearer ${FAKE_OPENAI_KEY}`) {
      json(401, {
        error: { message: "Incorrect API key provided: sk-abcdefghijklmnopqrstuvwxyz" },
      });
      return;
    }
    if (req.url === "/v1/models") {
      json(200, {
        object: "list",
        data: [{ id: "fake-oa-1", object: "model" }, { id: "fake-oa-2" }],
      });
      return;
    }
    if (req.url === "/v1/chat/completions") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const words = `OA reply to: ${lastUser(body)}`.split(/(?<=\s)/);
      await streamWords(
        res,
        fake,
        words,
        2,
        (word) =>
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: word }, finish_reason: null }] })}\n\n`,
        () =>
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 9, completion_tokens: words.length } })}\n\ndata: [DONE]\n\n`,
      );
      return;
    }
    json(404, { error: { message: "not found" } });
  });
}
