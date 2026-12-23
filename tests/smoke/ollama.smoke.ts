import { cpus, totalmem } from "node:os";
import { writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { originOf } from "@/server/ai/net/safe-fetch.ts";
import { ollamaAdapter } from "@/server/ai/providers/ollama.ts";
import type { ConnectionTarget, DiscoveredModel } from "@/server/ai/providers/types.ts";

// Phase 7 gate: a real local model, through the same adapter and network policy the app
// uses. Opt-in (`pnpm test:ai-smoke`); never part of `pnpm verify`.
//   AI_SMOKE_URL    Ollama address (default http://127.0.0.1:11434; only this origin is allowed)
//   AI_SMOKE_MODEL  model to run (default: the smallest installed chat model)
//   AI_SMOKE_OUT    optional path for a JSON record of the result
// The prompt is synthetic. Nothing leaves this computer: cloud is refused by the policy.

const url = process.env.AI_SMOKE_URL ?? "http://127.0.0.1:11434";
const target: ConnectionTarget = {
  type: "ollama",
  baseUrl: url,
  apiKey: null,
  timeoutMs: 300_000,
  cloudConsent: false,
  policy: { localEndpoints: new Set([originOf(new URL(url))]), allowCloud: false },
};
const PROMPT = "In one short sentence, describe a lighthouse on a foggy night.";

function sizeOf(model: DiscoveredModel): number {
  const match = /([\d.]+)\s*B/i.exec(model.capabilities.parameterSize ?? "");
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

it("discovers, streams and cancels against the local Ollama", async () => {
  const record: Record<string, unknown> = {
    url,
    host: {
      cpu: cpus()[0]?.model ?? "unknown",
      cores: cpus().length,
      ramGiB: Math.round(totalmem() / 2 ** 30),
    },
  };

  const check = await ollamaAdapter.testConnection(target);
  expect(check.ok).toBe(true);
  record.server = check.detail;

  const models = await ollamaAdapter.listModels(target);
  expect(models.length).toBeGreaterThan(0);
  record.models = models.map((m) => ({
    id: m.modelId,
    parameters: m.capabilities.parameterSize,
    quantization: m.capabilities.quantization,
    contextWindow: m.capabilities.contextWindow,
    reasoning: m.capabilities.reasoning,
  }));

  const chat = models.filter((m) => !m.capabilities.embeddings);
  const wanted = process.env.AI_SMOKE_MODEL;
  const model = wanted
    ? chat.find((m) => m.modelId === wanted)
    : [...chat].sort((a, b) => sizeOf(a) - sizeOf(b))[0];
  if (!model) throw new Error(`model ${wanted ?? "(any)"} is not installed`);
  record.model = model.modelId;

  // 1. A complete short answer, with timings.
  const started = performance.now();
  let first: number | null = null;
  let text = "";
  let usage: unknown = null;
  let finish: string | null = null;
  for await (const delta of ollamaAdapter.streamChat(
    target,
    {
      model: model.modelId,
      messages: [{ role: "user", content: PROMPT }],
      parameters: {
        temperature: 0.7,
        maxOutput: 80,
        ...(model.capabilities.reasoning ? { reasoning: false } : {}),
      },
      capabilities: model.capabilities,
    },
    new AbortController().signal,
  )) {
    if (delta.type === "text") {
      first ??= performance.now();
      text += delta.text;
    } else if (delta.type === "usage") usage = delta;
    else if (delta.type === "done") finish = delta.finishReason;
  }
  const ended = performance.now();
  expect(text.trim().length).toBeGreaterThan(0);
  record.complete = {
    firstTokenMs: first === null ? null : Math.round(first - started),
    totalMs: Math.round(ended - started),
    outputChars: text.length,
    usage,
    finishReason: finish,
    sample: text.trim().slice(0, 200),
  };

  // 2. Cancel part-way: the stream ends promptly and the adapter reports "canceled".
  const controller = new AbortController();
  let received = 0;
  let canceledAt = 0;
  let category: string | null = null;
  try {
    for await (const delta of ollamaAdapter.streamChat(
      target,
      {
        model: model.modelId,
        messages: [{ role: "user", content: "Count slowly from one to two hundred in words." }],
        parameters: {
          maxOutput: 600,
          ...(model.capabilities.reasoning ? { reasoning: false } : {}),
        },
        capabilities: model.capabilities,
      },
      controller.signal,
    )) {
      if (delta.type === "text") received++;
      if (received === 5 && canceledAt === 0) {
        canceledAt = performance.now();
        controller.abort();
      }
    }
  } catch (error) {
    category = (error as { category?: string }).category ?? String(error);
  }
  const stoppedMs = Math.round(performance.now() - canceledAt);
  expect(category).toBe("canceled");
  expect(stoppedMs).toBeLessThan(2000);
  record.cancel = { chunksBeforeCancel: received, stoppedWithinMs: stoppedMs, category };

  // 3. An address outside the allow-list is refused before any connection.
  await expect(
    ollamaAdapter.testConnection({ ...target, baseUrl: "http://127.0.0.1:11435" }),
  ).rejects.toMatchObject({ category: "policy" });

  process.stdout.write(`${JSON.stringify(record, null, 2)}\n`);
  if (process.env.AI_SMOKE_OUT)
    writeFileSync(process.env.AI_SMOKE_OUT, JSON.stringify(record, null, 2));
});
