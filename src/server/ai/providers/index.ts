import "server-only";
import { mockAdapter } from "@/server/ai/providers/mock.ts";
import { ollamaAdapter } from "@/server/ai/providers/ollama.ts";
import { openAiCompatibleAdapter } from "@/server/ai/providers/openai-compatible.ts";
import type { ProviderAdapter, ProviderKind } from "@/server/ai/providers/types.ts";

const ADAPTERS: Record<ProviderKind, ProviderAdapter> = {
  mock: mockAdapter,
  ollama: ollamaAdapter,
  openai_compatible: openAiCompatibleAdapter,
};

export function adapterFor(kind: ProviderKind): ProviderAdapter {
  return ADAPTERS[kind];
}
