import "server-only";
import { adapterFor } from "@/server/ai/providers/index.ts";
import { packVectors } from "@/server/ai/meaning/vectors.ts";
import { ApiError } from "@/server/http/errors.ts";
import { effectiveCaps, isUsable, targetFor } from "@/server/services/ai/common.ts";
import { runnableModel, unavailableError, type RunnableModel } from "@/server/services/ai/runs.ts";

// The embedding model of a library (ADR-150): any one its connection reports as such, on this
// computer only. None is preferred or refused by name.

const refuse = (message: string, reason: string) =>
  new ApiError("invalid_request", message, { details: { reason } });

export async function meaningModel(workspaceId: string, modelId: string): Promise<RunnableModel> {
  const model = await runnableModel(workspaceId, modelId);
  if (model.connection.location === "cloud") {
    throw refuse(
      "Search by meaning uses models on this computer only. It reads the whole book, so cloud models can't be chosen.",
      "cloud_refused",
    );
  }
  if (!effectiveCaps(model).embeddings || !adapterFor(model.connection.type).embed) {
    throw refuse(
      "This model writes text. Search by meaning needs an embedding model.",
      "not_an_embedding_model",
    );
  }
  if (!isUsable(model, model.connection)) throw unavailableError(model.connection.location);
  return model;
}

// One request at a time in this process, a question before the next passages.
let tail: Promise<unknown> = Promise.resolve();

/** Vectors for these texts, checked and packed. Throws a ProviderError. */
export function embed(model: RunnableModel, texts: string[]): Promise<Int8Array[]> {
  const work = tail.then(async () => {
    const raw = await adapterFor(model.connection.type).embed?.(targetFor(model.connection), {
      model: model.modelId,
      texts,
    });
    return packVectors(raw, texts.length);
  });
  tail = work.catch(() => undefined);
  return work;
}
