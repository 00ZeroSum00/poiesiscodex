// Next.js calls register() once when a server process starts. It starts the in-process
// job worker (FND-018, ADR-035) unless JOB_WORKER=off (tests and one-off tools).
// It also marks AI generations left unfinished by a previous process as interrupted
// (ADR-083); they are never sent again automatically.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const runs = globalThis as unknown as { poiesisRunsSwept?: boolean };
  if (!runs.poiesisRunsSwept) {
    runs.poiesisRunsSwept = true;
    const [{ markInterruptedRuns }, { db }] = await Promise.all([
      import("@/server/ai/executor.ts"),
      import("@/server/db/client.ts"),
    ]);
    await markInterruptedRuns(db).catch(() => undefined);
  }
  if (process.env.JOB_WORKER === "off") return;
  const marker = globalThis as unknown as { poiesisWorkerStarted?: boolean };
  if (marker.poiesisWorkerStarted) return;
  marker.poiesisWorkerStarted = true;
  const [{ startWorker }, { db }] = await Promise.all([
    import("@/server/jobs/worker.ts"),
    import("@/server/db/client.ts"),
  ]);
  startWorker(db);
  const { noteInterruptedIndexing, startMeaningIndexer } =
    await import("@/server/services/meaning/indexer.ts");
  await noteInterruptedIndexing(db).catch(() => undefined);
  startMeaningIndexer(db);
  // Story checks the app was running when it stopped go on from the last finished scene (ADR-148).
  const { resumeInterruptedChecks } = await import("@/server/services/checks/runner.ts");
  await resumeInterruptedChecks(db).catch(() => undefined);
}
