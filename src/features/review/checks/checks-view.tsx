"use client";

import { useMemo, useState } from "react";
import { BrandIcon } from "@/components/ui/brand-icon.tsx";
import { Button } from "@/components/ui/button.tsx";
import { CheckSetup } from "@/features/review/checks/check-setup.tsx";
import { CurrentCheck, EarlierChecks } from "@/features/review/checks/check-report.tsx";
import { FindingsList } from "@/features/review/checks/findings-list.tsx";
import { useChecks } from "@/features/review/checks/use-checks.ts";
import type { Outline } from "@/shared/review/analyze.ts";
import type { ReviewDto } from "@/shared/schemas/review.ts";

// Review → Checks (REV-008, ADR-149): a model on this computer reads chosen scenes beside the
// Codex and earlier passages, and lists possible contradictions for the author to decide on.

export function ChecksView({
  novelId,
  data,
  outline,
  revision,
}: {
  novelId: string;
  data: ReviewDto;
  outline: Outline;
  /** Goes up when the Codex changes or the author refreshes. */
  revision: number;
}) {
  const { checks, current, findings, error, lost, reload, setFinding } = useChecks(
    novelId,
    revision,
  );
  const [wantsNew, setWantsNew] = useState(false);
  const excluded = useMemo(
    () =>
      new Set(
        data.structure.acts.flatMap((act) =>
          act.chapters.flatMap((chapter) =>
            chapter.scenes.filter((scene) => scene.aiExcluded).map((scene) => scene.id),
          ),
        ),
      ),
    [data],
  );

  if (!checks || !findings) {
    return error ? (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="text-danger">
          {error}
        </p>
        <Button
          onClick={() => {
            void reload();
          }}
        >
          Try again
        </Button>
      </div>
    ) : (
      <p className="text-ink-muted" aria-busy>
        Loading the checks…
      </p>
    );
  }

  const running = current?.state === "running";
  // The running one is shown above, as it is now.
  const ended = checks.filter((check) => check.id !== current?.id || !running);
  const first = current === null;
  const setup = !running && (first || wantsNew);
  return (
    <div className="flex flex-col gap-8">
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
      {current ? (
        <CurrentCheck novelId={novelId} check={current} lost={lost} onChanged={reload} />
      ) : null}
      {setup ? (
        <section aria-labelledby="new-check" className="flex flex-col gap-4">
          <div className="flex items-start gap-4">
            {first ? <BrandIcon name="document-compare" size={56} /> : null}
            <div>
              <h2 id="new-check" className="text-heading font-semibold">
                {first ? "Check the story for contradictions" : "New check"}
              </h2>
              <p className="max-w-prose text-ink-muted">
                A model on this computer reads your scenes beside your Codex and what happened
                earlier, and lists what might not agree. It can be wrong and it can miss things. It
                changes nothing in your novel.
              </p>
            </div>
          </div>
          <CheckSetup
            novelId={novelId}
            outline={outline}
            excluded={excluded}
            lastModelId={checks[0]?.modelId ?? null}
            onStarted={async () => {
              await reload();
              setWantsNew(false);
            }}
          />
        </section>
      ) : running ? null : (
        <div>
          <Button
            variant="primary"
            onClick={() => {
              setWantsNew(true);
            }}
          >
            New check
          </Button>
        </div>
      )}
      {findings.length > 0 ? (
        <FindingsList
          novelId={novelId}
          outline={outline}
          findings={findings}
          onChanged={setFinding}
          reload={reload}
        />
      ) : null}
      {ended.length > 0 ? (
        <EarlierChecks novelId={novelId} checks={ended} onChanged={reload} />
      ) : null}
    </div>
  );
}
