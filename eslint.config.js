// @ts-check
import js from "@eslint/js";
import nextVitals from "eslint-config-next/core-web-vitals";
import globals from "globals";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "node_modules/",
      ".next/",
      "coverage/",
      "data/",
      "backups/",
      "src/generated/",
      "next-env.d.ts",
      "test-results*/",
      "playwright-report*/",
      "desktop/build/",
      "desktop/vendor/",
    ],
  },
  // Next.js, React, hooks and jsx-a11y rules (eslint-config-next supports ESLint 10).
  ...nextVitals.map((config) => ({ ...config, files: ["src/**/*.{ts,tsx}"] })),
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
      eqeqeq: ["error", "always"],
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  {
    // Browser-facing code must never import server-only modules (MP§4, ARCHITECTURE §2).
    files: ["src/components/**", "src/features/**", "src/shared/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/server/**", "@/server/*", "@/server/**"],
              message: "Client and shared code must not import server modules.",
            },
          ],
        },
      ],
    },
  },
  {
    // Command-line scripts report to the terminal.
    files: ["scripts/**", "desktop/scripts/**"],
    rules: { "no-console": "off" },
  },
  {
    // Next route handlers and server components are async by design; React event props
    // receive promise-returning handlers wrapped in void.
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "@typescript-eslint/require-await": "off",
    },
  },
  {
    // node:test runs a file's tests in order by itself; `test()` isn't awaited.
    files: ["desktop/tests/**"],
    rules: {
      "@typescript-eslint/no-floating-promises": [
        "error",
        { allowForKnownSafeCalls: [{ from: "package", name: "test", package: "node:test" }] },
      ],
    },
  },
  {
    // The program's own screens: plain scripts, run by the page as they are.
    files: ["desktop/src/ui/*.{js,cjs}"],
    languageOptions: { globals: { ...globals.browser }, sourceType: "script" },
    rules: { "@typescript-eslint/no-require-imports": "off" },
  },
  {
    files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
    ...tseslint.configs.disableTypeChecked,
  },
);
