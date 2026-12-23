import "server-only";
import { MIN_ROOM, roomFor, type CheckBudget } from "@/server/ai/checks/requests.ts";
import { ApiError } from "@/server/http/errors.ts";
import { effectiveCaps, isUsable } from "@/server/services/ai/common.ts";
import { contextToUse } from "@/server/services/ai/context.ts";
import {
  resolveParameters,
  runnableModel,
  unavailableError,
  type RunnableModel,
} from "@/server/services/ai/runs.ts";

// The model a check uses and the room it has (ADR-148): the same rules for every model, from
// what its connection reports or the owner has set. None is preferred or refused by name.

/** Answer room: a list of findings, or a model's thinking and the list. */
const ANSWER = 2_048;
const ANSWER_THINKING = 8_192;

export interface CheckModel {
  model: RunnableModel;
  parameters: ReturnType<typeof resolveParameters>;
  budget: CheckBudget;
}

/** Refuses a model that can't be used now, isn't on this computer, or has too little room. */
export async function checkModel(
  workspaceId: string,
  modelId: string,
  thinking: boolean,
): Promise<CheckModel> {
  const model = await runnableModel(workspaceId, modelId);
  if (model.connection.location === "cloud") {
    throw new ApiError(
      "invalid_request",
      "Story checks use models on this computer only. A check sends much of the book, so cloud models can't be chosen.",
      { details: { reason: "cloud_refused" } },
    );
  }
  if (!isUsable(model, model.connection)) throw unavailableError(model.connection.location);
  const { contextToUse: context } = contextToUse(model);
  const limit = effectiveCaps(model).maxOutput ?? Number.POSITIVE_INFINITY;
  const answer = Math.min(
    limit,
    thinking ? ANSWER_THINKING : ANSWER,
    Math.floor(context / (thinking ? 2 : 4)),
  );
  const parameters = resolveParameters(model, [
    { maxOutput: answer, reasoning: thinking, temperature: 0 },
  ]);
  // A stop word set for prose could end the list in the middle.
  delete parameters.sent.stop;
  const budget = { contextToUse: context, answer };
  if (roomFor(budget) < MIN_ROOM) {
    throw new ApiError(
      "invalid_request",
      `This model's context of ${String(context)} tokens is too small for a story check. If it can use more, set that in AI settings.`,
      { details: { reason: "context_too_small" } },
    );
  }
  return { model, parameters, budget };
}
