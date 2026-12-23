// Loads .env for command-line scripts. Variables already set in the environment win, so
// tests can point scripts at disposable databases.
export function loadDotEnv(file = ".env"): void {
  try {
    process.loadEnvFile(file);
  } catch {
    // No .env file: rely on the real environment.
  }
}

/** Environment for child processes we start: product telemetry and update checks off. */
export function quietEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: "1",
    CHECKPOINT_DISABLE: "1",
    PRISMA_HIDE_UPDATE_MESSAGE: "1",
    ...extra,
  };
}

/** Command-line arguments without the "--" separator that `pnpm <script> -- …` forwards. */
export function cliArgs(): string[] {
  const args = process.argv.slice(2);
  return args[0] === "--" ? args.slice(1) : args;
}
