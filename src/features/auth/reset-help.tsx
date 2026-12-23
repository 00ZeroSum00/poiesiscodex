const code = "rounded bg-sunken px-1 font-mono text-control";

/** How to get a reset link: only from the computer PoiesisCodex runs on. */
export function ResetHelp() {
  return (
    <p className="text-ink-muted">
      On the computer running PoiesisCodex, open a terminal in its folder and run{" "}
      <code className={code}>node scripts/prod-reset-password.ts</code> (for a development copy,{" "}
      <code className={code}>pnpm owner:reset-password</code>). It prints a link that works once,
      for 30 minutes. No email is sent.
    </p>
  );
}
