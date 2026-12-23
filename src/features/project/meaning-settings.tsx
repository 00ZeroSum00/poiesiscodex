"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ModelPicker } from "@/features/ai/model-picker.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { count } from "@/shared/review/check-words.ts";
import type { CollectionDto, ModelDto } from "@/shared/schemas/ai.ts";
import type { MeaningAction, MeaningStatusDto } from "@/shared/schemas/meaning.ts";
import { meaningState } from "@/shared/search/meaning-words.ts";

// Search by meaning for a novel (CTX-013, ADR-150): the switch, the model and the progress.

const POLL_MS = 3_000;

export function MeaningSettings({ novelId, canWrite }: { novelId: string; canWrite: boolean }) {
  const [status, setStatus] = useState<MeaningStatusDto | null>(null);
  const [models, setModels] = useState<ModelDto[] | null>(null);
  const [collections, setCollections] = useState<CollectionDto[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const path = `/novels/${novelId}/meaning`;

  const load = useCallback(async () => {
    try {
      setStatus(await apiFetch<MeaningStatusDto>(path));
    } catch (error) {
      setProblem(errorMessage(error));
    }
  }, [path]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load of server data
    void load();
    Promise.all([apiFetch<ModelDto[]>("/ai/models"), apiFetch<CollectionDto[]>("/ai/collections")])
      .then(([all, groups]) => {
        setModels(all.filter((m) => m.location === "local" && m.capabilities.embeddings));
        setCollections(groups);
      })
      .catch(() => {
        setModels([]);
      });
  }, [load]);

  const moving = status?.on === true && status.state !== "ready" && status.state !== "paused";
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [moving, load]);

  const send = async (method: "PUT" | "POST", body: object) => {
    setBusy(true);
    setProblem(null);
    try {
      setStatus(await apiFetch<MeaningStatusDto>(path, { method, body }));
      setPicked(null);
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const act = (action: MeaningAction) => void send("POST", { action });

  if (!status || !models) {
    return problem ? (
      <p role="alert" className="text-danger">
        {problem}
      </p>
    ) : (
      <p className="text-ink-muted">Loading…</p>
    );
  }

  const usable = models.filter((m) => m.usable);
  const modelId =
    picked ?? status.model?.id ?? (usable.length === 1 ? (usable[0]?.id ?? null) : null);
  const changed = status.model !== null && modelId !== null && modelId !== status.model.id;
  const unfinished = status.on && status.state !== "ready";

  return (
    <section aria-labelledby="meaning-heading" className="flex max-w-prose flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id="meaning-heading" className="font-semibold">
          Search by meaning
        </h2>
        <p className="text-ink-muted">
          Finds passages that say something similar in other words, such as a storm at sea when you
          wrote about a gale. Story checks use it too, to find earlier passages that belong to a
          scene.
        </p>
      </div>
      {models.length === 0 ? (
        <p>
          This needs an embedding model in Ollama on this computer: a small model that compares
          texts and writes nothing. When you have one, refresh the models in AI settings.
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          <ModelPicker
            label="Embedding model"
            models={models}
            collections={collections}
            value={modelId}
            onChange={setPicked}
          />
          <p className="text-xs text-ink-muted">One model for all your novels.</p>
          {changed ? (
            <div className="flex flex-col items-start gap-2">
              <p>
                With another model, everything is read again
                {status.otherNovels > 0
                  ? `, also in ${count(status.otherNovels, "other novel")}`
                  : ""}
                .
              </p>
              {status.on ? (
                <Button
                  busy={busy}
                  disabled={!canWrite}
                  onClick={() => void send("PUT", { on: true, modelId })}
                >
                  Change the model
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          checked={status.on}
          disabled={!canWrite || busy || (!status.on && modelId === null)}
          onChange={(event) => {
            void send(
              "PUT",
              event.target.checked ? { on: true, ...(modelId ? { modelId } : {}) } : { on: false },
            );
          }}
        />
        <span>
          Search this novel by meaning
          <span className="block text-ink-muted">
            The model reads the scenes, the Codex and the musings of this novel and its series, in
            the background and with pauses. Nothing leaves this computer. Text hidden from AI is
            never read, so it isn’t found this way. Codex entries and musings set to “Only when I
            add it” are read for this search.
          </span>
        </span>
      </label>
      {status.on ? (
        <div className="flex flex-col gap-2">
          <p role="status">{meaningState(status)}</p>
          {unfinished && status.total > 0 ? (
            <progress
              className="w-full max-w-sm"
              aria-label="Texts ready"
              max={status.total}
              value={status.done + status.unreadable}
            />
          ) : null}
          {status.problem ? <p className="text-danger">{status.problem}</p> : null}
          {status.unreadable > 0 ? (
            <p className="text-ink-muted">
              The model could not read {count(status.unreadable, "text")}. It tries again when the
              text changes.
            </p>
          ) : null}
          {canWrite ? (
            <div className="flex flex-wrap gap-2">
              {status.state === "indexing" || status.state === "waiting" ? (
                <Button
                  busy={busy}
                  onClick={() => {
                    act("pause");
                  }}
                >
                  Pause
                </Button>
              ) : null}
              {status.state === "paused" ||
              status.state === "retrying" ||
              (status.state === "ready" && (status.unreadable > 0 || status.pausedBy)) ? (
                <Button
                  busy={busy}
                  onClick={() => {
                    act("continue");
                  }}
                >
                  {status.pausedBy ? "Go on" : "Try again now"}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                busy={busy}
                onClick={() => {
                  act("again");
                }}
              >
                Read everything again
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {problem ? (
        <p role="alert" className="text-danger">
          {problem}
        </p>
      ) : null}
    </section>
  );
}
