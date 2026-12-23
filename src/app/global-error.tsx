"use client";

// Last-resort error page when the root layout itself fails (for example, the database is
// down). It cannot rely on the layout's styles, so it uses minimal inline-free markup.
export default function GlobalError({ reset }: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <main>
          <h1>PoiesisCodex can&apos;t load right now</h1>
          <p>
            Check that the database is running, then try again. Nothing you saved has been lost.
          </p>
          <button type="button" onClick={reset}>
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
