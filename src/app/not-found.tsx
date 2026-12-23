import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 px-4 text-center">
      <p className="text-xs tracking-wide text-ink-muted uppercase">404</p>
      <h1 className="text-title font-semibold">This page doesn&apos;t exist</h1>
      <p className="max-w-sm text-ink-muted">
        It may have been moved, or you may not have access to it.
      </p>
      <Link href="/" className="text-accent underline underline-offset-2">
        Go to your library
      </Link>
    </main>
  );
}
