import { defineConfig, devices } from "@playwright/test";
import { E2E_ORIGIN, E2E_PART, E2E_REPORT, E2E_RESULTS } from "./tests/e2e/env.ts";

// Browser tests (MP§12) against the production build on 127.0.0.1:3211 and a disposable
// poiesis_e2e database. Chromium and WebKit at the four layout widths (DESIGN §5).
// Tests run one at a time because they share one owner account.

const VIEWPORTS = {
  "1440": { width: 1440, height: 900 },
  "1280": { width: 1280, height: 800 },
  "768": { width: 768, height: 1024 },
  "390": { width: 390, height: 844 },
} as const;

const browsers = [
  { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  { name: "webkit", use: { ...devices["Desktop Safari"] } },
] as const;

const appProjects = browsers.flatMap((browser) =>
  Object.entries(VIEWPORTS).map(([label, viewport], index) => ({
    name: `${browser.name}-${label}`,
    testMatch:
      /(a11y|app|library|plan|write|codex|r1|ai|prompts|write-ai|chat|review|import|phase12|personas|assets|research|chronology|atlas|family|graph|genealogy|system|mentions|checks|meaning|tabs)\.spec\.ts/,
    dependencies: ["owner-setup"],
    use: {
      ...browser.use,
      viewport,
      // Each project is a distinct client for the server's per-IP sign-in limit.
      extraHTTPHeaders: { "x-forwarded-for": `198.18.${browsers.indexOf(browser)}.${index + 1}` },
    },
  })),
);

/** Which sizes each part runs, about equally long; together they are every project once. */
const PARTS: Record<number, string[]> = {
  1: ["webkit-1440"],
  2: ["webkit-1280", "chromium-390"],
  3: ["webkit-768", "chromium-1440"],
  4: ["webkit-390", "chromium-768", "chromium-1280"],
};
const partProjects =
  E2E_PART === 0 ? appProjects : appProjects.filter((p) => PARTS[E2E_PART]?.includes(p.name));
if (
  Object.values(PARTS).flat().sort().join() !==
  appProjects
    .map((p) => p.name)
    .sort()
    .join()
)
  throw new Error("The parts in playwright.config.ts must cover every project exactly once.");

export default defineConfig({
  testDir: "tests/e2e",
  outputDir: E2E_RESULTS,
  fullyParallel: false,
  workers: 1,
  forbidOnly: true,
  retries: 0,
  reporter: [["list"], ["html", { open: "never", outputFolder: E2E_REPORT }]],
  timeout: 30_000,
  use: {
    baseURL: E2E_ORIGIN,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "owner-setup",
      testMatch: /setup\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], viewport: VIEWPORTS["1440"] },
    },
    ...partProjects,
    {
      name: "sessions",
      testMatch: /sessions\.spec\.ts/,
      dependencies: partProjects.map((project) => project.name),
      use: { ...devices["Desktop Chrome"], viewport: VIEWPORTS["1440"] },
    },
  ],
  webServer: {
    command: "node tests/e2e/serve.ts",
    url: `${E2E_ORIGIN}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});
