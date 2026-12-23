"use client";

import { Button } from "@/components/ui/button.tsx";

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="flex min-h-[60dvh] flex-col items-center justify-center gap-3 px-4 text-center">
      <h1 className="text-title font-semibold">Something went wrong</h1>
      <p className="max-w-sm text-ink-muted">
        Nothing you saved has been lost. Try again, and if it keeps happening, check that the
        database is running.
      </p>
      {error.digest ? <p className="text-xs text-ink-muted">Reference: {error.digest}</p> : null}
      <Button variant="primary" onClick={reset}>
        Try again
      </Button>
    </main>
  );
}
