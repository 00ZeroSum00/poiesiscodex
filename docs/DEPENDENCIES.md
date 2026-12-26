# PoiesisCodex — proposed dependency baseline

Status: **Approved by owner 12 December 2026**. Checked on 12 December 2026 against the npm registry (`npm view <pkg> version license time dist-tags peerDependencies engines`), the Node.js release schedule (`nodejs/Release/schedule.json`), `postgresql.org/versions.json` and Docker Hub tag listings. Phase 0b (12 Dec 2026) installed only the development toolchain: typescript 6.0.3, eslint 10.16.0, @eslint/js 10.0.1, typescript-eslint 8.75.0, globals 17.15.0, prettier 3.10.2, vitest + @vitest/coverage-v8 5.1.2, @types/node 26.6.12 and zod 4.6.7 (ADR-020). Versions are re-checked at install time in Phase 0b; any change is recorded in `DECISIONS.md` and the lockfile becomes the source of truth.

Selection rule: newest **stable** release that is compatible with the rest of the stack, has had at least a few days in the wild, is actively maintained and has a permissive licence. Pre-releases, RCs and packages whose `latest` tag points to an RC are rejected.

## Runtime and infrastructure

| Component               | Pin                                                                     | Licence      | Notes                                                                                                                                         |
| ----------------------- | ----------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js                 | **26.15.0** LTS "Lithium" (Active LTS since 2026-10-28, EOL 2029-04-30) | MIT          | This PC has 26.13.1; engines field will accept `>=26.13 <27`. Node 24 (maintenance) is the fallback.                                          |
| pnpm                    | **11.28.9** (`packageManager` field)                                    | MIT          | Already installed. Corepack is not bundled with this Node line, so pnpm is pinned via `packageManager` and documented install.                |
| PostgreSQL              | **18.7** (`postgres:18.7-bookworm`)                                     | PostgreSQL   | Supported to 2030-11. PostgreSQL 19.0 was released 2026-11-19 and has no minor fixes yet, so it is not chosen for a data-integrity-first app. |
| Node container base     | `node:26.15.0-bookworm-slim`                                            | MIT / Debian | glibc base avoids musl issues with Prisma engines and `sharp`.                                                                                |
| Docker Engine / Compose | 29.9.3 / v5.7.1 (installed)                                             | Apache-2.0   | Compose files use the current spec; no Swarm features.                                                                                        |
| Ollama                  | existing instance only (latest upstream v0.40.22, 2026-12-05)           | MIT          | Not installed or bundled by this project.                                                                                                     |

## Application

| Package                                                                           | Pin           | Licence                                                    | Why                                                                                                                                                                                                |
| --------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| next                                                                              | 16.5.3        | MIT                                                        | App Router, Node runtime, `output: "standalone"` for self-hosting                                                                                                                                  |
| react, react-dom                                                                  | 19.3.1        | MIT                                                        | Required by Next 16                                                                                                                                                                                |
| typescript                                                                        | **6.0.3**     | Apache-2.0                                                 | TypeScript 7.0.2 is `latest`, but `typescript-eslint` 8.75 and `eslint-config-next` 16.5.1 declare `typescript <6.1.0`. Adopt 7.x when the lint toolchain supports it.                             |
| prisma, @prisma/client, @prisma/adapter-pg                                        | **7.10.1**    | Apache-2.0                                                 | The `prisma` package's `latest` dist-tag currently points to `8.0.0-rc.43`; we pin the stable 7.10.1 explicitly.                                                                                   |
| pg                                                                                | 8.23.1        | MIT                                                        | Driver used by the Prisma adapter and by backup scripts' health checks                                                                                                                             |
| zod                                                                               | 4.6.7         | MIT                                                        | Shared validation for API and AI output                                                                                                                                                            |
| better-auth                                                                       | 1.7.31        | MIT                                                        | Self-hosted email/password sessions, secure cookies, rate limiting, Prisma adapter; supports Next 16 and Prisma 7. Sign-up is disabled after owner bootstrap.                                      |
| @tiptap/core, react, pm, starter-kit, extensions, extension-highlight, suggestion | 3.35.3        | MIT                                                        | OSS packages only. **No Tiptap Pro / Cloud extensions.**                                                                                                                                           |
| @tanstack/react-query                                                             | 5.108.7       | MIT                                                        | Server state                                                                                                                                                                                       |
| @tanstack/react-virtual                                                           | 3.14.34       | MIT                                                        | Long lists (Codex, scene lists)                                                                                                                                                                    |
| zustand                                                                           | 5.1.0         | MIT                                                        | Ephemeral UI state (panels, layout)                                                                                                                                                                |
| tailwindcss                                                                       | 4.3.5         | MIT                                                        | Styling against our own tokens                                                                                                                                                                     |
| radix-ui                                                                          | 1.8.4         | MIT                                                        | Accessible primitives (dialog, popover, menu, tabs, tooltip)                                                                                                                                       |
| lucide-react                                                                      | 1.89.0        | ISC                                                        | Icons. 1.91.0 was same-day; pinned 1.89.0 (ADR-022)                                                                                                                                                |
| @atlaskit/pragmatic-drag-and-drop (+ hitbox)                                      | 4.0.1 / 3.0.0 | Apache-2.0                                                 | Actively maintained drag-and-drop. See DECISIONS ADR-008: `@dnd-kit/core` was last published Dec 2024 and `@dnd-kit/react` is still 0.x. Keyboard moves are our own "Move to…" actions either way. |
| fractional-indexing                                                               | 4.0.0         | CC0-1.0                                                    | Rank keys for ordering                                                                                                                                                                             |
| idb                                                                               | 8.0.4         | ISC                                                        | IndexedDB wrapper for pending drafts                                                                                                                                                               |
| pino                                                                              | 10.4.0        | MIT                                                        | Structured logs (content-free)                                                                                                                                                                     |
| file-type                                                                         | 22.3.0        | MIT                                                        | Upload signature sniffing                                                                                                                                                                          |
| sharp                                                                             | 0.35.6        | Apache-2.0 (bundles libvips, LGPL-3.0, dynamically linked) | Thumbnails, safe image decode                                                                                                                                                                      |

Added in later phases (pinned when the phase starts, listed here so licences are reviewed up front):

| Package                                     | Current                | Licence      | Phase                                                    |
| ------------------------------------------- | ---------------------- | ------------ | -------------------------------------------------------- |
| docx                                        | 9.16.2                 | MIT          | 6 (DOCX export)                                          |
| fflate                                      | 0.8.4                  | MIT          | 6 (bundle ZIP; chosen over jszip, which is dual MIT/GPL) |
| mammoth                                     | 1.13.1                 | BSD-2-Clause | 11 (DOCX import)                                         |
| react-markdown, remark-gfm, rehype-sanitize | 10.1.0 / 4.0.1 / 6.0.0 | MIT          | 9 (safe chat rendering)                                  |
| pgvector                                    | —                      | PostgreSQL   | Not used: search by meaning works without it (ADR-150)   |

Not used: the `ollama` and `openai` npm SDKs. Provider calls go through our own `safeFetch` so SSRF rules apply to every request.

### Embedding models for search by meaning

Not part of the project and not downloaded. The author chooses and installs one in Ollama; any embedding model may be used. Read on 23 December 2026 from ollama.com and the model cards:

| Model                | Download | Licence                        | Dimensions | Languages |
| -------------------- | -------- | ------------------------------ | ---------- | --------- |
| nomic-embed-text     | 274 MB   | Apache-2.0                     | 768        | English   |
| qwen3-embedding:0.6b | 639 MB   | Apache-2.0                     | 1024       | 100+      |
| embeddinggemma       | 622 MB   | Gemma terms (use restrictions) | 768        | 100+      |

## Development and test

| Package                                    | Pin                                                   | Licence                        |
| ------------------------------------------ | ----------------------------------------------------- | ------------------------------ |
| vitest, @vitest/coverage-v8                | 5.1.2                                                 | MIT                            |
| vite, @vitejs/plugin-react                 | 8.4.2 / 6.3.1                                         | MIT                            |
| jsdom                                      | 31.2.0                                                | MIT                            |
| @testing-library/react                     | 16.3.3                                                | MIT                            |
| @playwright/test                           | 1.66.0                                                | Apache-2.0                     |
| @axe-core/playwright                       | 4.14.1                                                | MPL-2.0 (dev only, unmodified) |
| testcontainers, @testcontainers/postgresql | not installed (ADR-028)                               | —                              |
| eslint                                     | 10.16.0 (10.17.0 is one day old; re-check at install) | MIT                            |
| typescript-eslint                          | 8.75.0                                                | MIT                            |
| eslint-config-next                         | 16.5.3                                                | MIT                            |
| prettier                                   | 3.10.3                                                | MIT                            |
| @types/node                                | 26.x                                                  | MIT                            |

## Fonts (self-hosted, no CDN)

Installed in Phase 1 (ADR-023): `@fontsource-variable/atkinson-hyperlegible-next` **5.3.1** (UI) and `@fontsource-variable/literata` **5.3.1** (manuscript), both SIL OFL-1.1 as declared by the packages and the upstream font projects. Next bundles the WOFF2 files at build time and serves them from our own origin; no CDN. **Source Serif 4** and **OpenDyslexic** (both OFL) were added with the editor font options in Phase 4 (below).

## Brand artwork (owner-supplied, 12 December 2026)

The PoiesisCodex logo (`assets/brand/logo-source.webp`) and the 193 icons (re-encoded to `public/brand/icons/*.webp`) were supplied by the owner for this project (ADR-049); the owner holds the rights. They are not third-party packages and carry no external licence terms in this repository. Re-encoding strips any embedded metadata.

## Proposed for Phase 13 (not installed)

| Package    | Version | Licence    | Use                                                  | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------- | ------- | ---------- | ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| pdfjs-dist | 6.5.438 | Apache-2.0 | Text extraction from research PDFs (job worker only) | No dependencies; latest release 2026-11-01. Legacy Node build, scripting off, no fonts or network (ADR-123). The alternative `unpdf` 3.1.0 (MIT) was published 2026-12-12 and is avoided while that new. Installed 2026-12-14 (P13-05) after re-checking: 6.5.438 still the latest release, Apache-2.0, Node ≥ 22.13. Its optional `@napi-rs/canvas` (page drawing only) is not installed (`ignoredOptionalDependencies` in pnpm-workspace.yaml), so the lockfile adds pdfjs-dist alone; pdfjs logs a one-time warning that it cannot draw pages, which does not affect text. pdfjs 6 has no `isEvalSupported` option (no eval path remains). Loaded at run time (`serverExternalPackages`), worker code in-thread; character maps read from the package on disk |

## Licence summary

All runtime dependencies above are MIT, ISC, Apache-2.0, BSD-2-Clause, CC0 or PostgreSQL. The only copyleft items are libvips (LGPL-3.0, dynamically linked through sharp) and axe-core (MPL-2.0, dev-only). Both are acceptable for a private deployment; neither requires disclosing PoiesisCodex source. `pnpm licenses:check` enforces this (FND-025); the named exceptions are listed in ADR-025.

## Phase 1 installs (12 December 2026)

Production: next 16.5.1, react/react-dom 19.3.1, @prisma/client + @prisma/adapter-pg 7.10.1, pg 8.23.1, better-auth 1.7.30, radix-ui 1.8.4, lucide-react 1.89.0, pino 10.4.0, server-only 0.0.1, zod 4.6.7, the two font packages above. Development: prisma 7.10.1, tailwindcss + @tailwindcss/postcss 4.3.5, @types/react, @types/react-dom, @types/pg, eslint-config-next 16.5.1, @playwright/test 1.66.0, @axe-core/playwright 4.14.1. Exact versions are in `package.json` and `pnpm-lock.yaml`.

## Phase 2 installs (12 December 2026)

Production: sharp 0.35.6 (Apache-2.0; libvips LGPL-3.0, dynamically linked — ADR-039), file-type 22.3.0 (MIT), fractional-indexing 4.0.0 (CC0-1.0). `pnpm add` printed peer-dependency warnings from ESLint plugins that declare ESLint ≤9; they predate Phase 2 and lint runs cleanly on ESLint 10.

Not yet installed (their phases): Tiptap, TanStack Query/Virtual, zustand, drag and drop (installed in Phase 3, below), idb, Vitest browser/jsdom tooling.

## Phase 3 installs (12 December 2026)

Production: `@atlaskit/pragmatic-drag-and-drop` **4.0.0** (Apache-2.0), pinned through a `pnpm-workspace.yaml` override because 4.0.1 was published inside the minimum release age (ADR-047). The `hitbox` package is not installed: drop edges are computed in `plan-shared.tsx`. `pnpm licenses:check` passed afterwards.

Overrides and notes:

- `effect` forced to **3.22.6** through `pnpm-workspace.yaml` (ADR-026, GHSA-7589-6fvf-x4pw in the 3.20.0 that `@prisma/config` pins).
- `@img/sharp-*` is now used at runtime through `sharp` for cover processing; the standalone build ships it explicitly (ADR-039). Next's own image optimisation stays off.
- Prisma prints a Node-version notice on Node 26 at install; accepted in ADR-024.
- Build scripts are allowed only for `prisma` and `@prisma/engines` (`allowBuilds` in `pnpm-workspace.yaml`).
- Playwright browser builds (Chromium, WebKit) are downloaded by `pnpm exec playwright install` from Playwright's CDN; they are test tools, not shipped.

## Phase 4 installs (12 December 2026)

All exact versions (`--save-exact`), all OSS; `pnpm licenses:check` OK (660 packages) and `pnpm audit` reported no known vulnerabilities at install time.

| Package                                                                                                                           | Version | Licence | Use                                             |
| --------------------------------------------------------------------------------------------------------------------------------- | ------- | ------- | ----------------------------------------------- |
| @tiptap/core, @tiptap/pm, @tiptap/react, @tiptap/starter-kit, @tiptap/extensions, @tiptap/extension-highlight, @tiptap/suggestion | 3.35.3  | MIT     | Editor (OSS packages only; no Pro/Cloud)        |
| @floating-ui/dom                                                                                                                  | 1.8.0   | MIT     | Positioning the formatting bar and the `/` menu |
| idb                                                                                                                               | 8.0.4   | ISC     | IndexedDB drafts                                |
| @fontsource-variable/source-serif-4                                                                                               | 5.3.2   | OFL-1.1 | Manuscript font option                          |
| @fontsource/opendyslexic                                                                                                          | 5.3.1   | OFL-1.1 | Dyslexia-friendly font option                   |

`scripts/check-licenses.ts` now accepts both `@fontsource/` and `@fontsource-variable/` under the named OFL font exception.

## Phase 18 updates (22 December 2026, ADR-141)

Patch releases only, each published at least four days earlier: next and eslint-config-next 16.5.1 → **16.5.3** (16.5.2 fixes five high and three moderate advisories), better-auth 1.7.30 → **1.7.31**, the seven `@tiptap/*` packages 3.35.2 → **3.35.3**, @floating-ui/dom 1.8.0 → **1.8.1**, @atlaskit/pragmatic-drag-and-drop 4.0.0 → **4.0.1** (override removed), prettier 3.10.2 → **3.10.3**, @types/react 19.3.3 → **19.3.4**. No new package. Licence check passes (660 packages).

- `mysql2` forced to **3.25.0** through `pnpm-workspace.yaml` (GHSA-f763-mv98-7rv9; prisma 7.10.1 pins 3.24.4). Unused: PostgreSQL only. Remove when Prisma updates.
- Left out as too new: globals 17.15.1, @atlaskit/pragmatic-drag-and-drop 4.0.2. Left out because it needs new browser downloads: @playwright/test 1.66.1. Not patches, so not in this phase: eslint 10.17, file-type 22.4, lucide-react 1.94, radix-ui 1.9, typescript-eslint 8.77, TypeScript 7, Prisma 8.

## Phase 18: PDF export (P18-06, ADR-146)

Approved by the owner on 2026-12-22. `pnpm licenses:check` and `pnpm audit` clean after installing.

| Package                                                                                                                                                                              | Pin                  | Licence | Notes                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------- | ------- | ---------------------------------------------------------------------------------------------- |
| pdfkit                                                                                                                                                                               | 0.21.0               | MIT     | Draws the PDF; released 2026-11                                                                |
| fontkit                                                                                                                                                                              | 3.1.1                | MIT     | Reads the bundled fonts; also pdfkit's own dependency, named directly because our code uses it |
| (through them) linebreak 2.x, png-js 3.x, fflate 0.8.4, brotli 2.2.0, dfa 2.0.0, restructure 3.0.2, unicode-trie 3.0.0, unicode-properties 2.x, @noble/hashes and @noble/ciphers 2.x | see `pnpm-lock.yaml` | MIT     | None runs an install script                                                                    |

Embedded fonts: Literata and Source Serif 4 (SIL OFL-1.1), which allows embedding in documents.

## Windows edition (`desktop/`, Phase 20)

Approved by the owner on 2026-12-24. Pinned in `desktop/pnpm-lock.yaml`.

| Part                         | Version               | Licence                                                                            | Use                                                 |
| ---------------------------- | --------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------- |
| Electron                     | 45.8.2                | MIT (Chromium: BSD and others, notices included)                                   | Window and server process                           |
| PostgreSQL for Windows (EDB) | 18.7-4                | PostgreSQL Licence; bundled libraries in `commandlinetools_3rd_party_licenses.txt` | Database, started by the program                    |
| pg, @types/pg                | 8.23.1                | MIT                                                                                | Database updates and checks                         |
| Atkinson Hyperlegible Next   | as in the app         | OFL-1.1 (`src/ui/font-LICENSE.txt`)                                                | Font of the first screens                           |
| electron-builder             | 26.18.1               | MIT; NSIS inside it: zlib licence                                                  | Makes the installer; only its small NSIS part ships |
| Chromium en-US dictionary    | 10-2, Electron 45.8.2 | SCOWL permission notice, BSD (Ispell) (`installer/spelling-en-US.txt`)             | Spelling without the internet (ADR-161)             |
| @types/node                  | 24.10.1               | MIT                                                                                | Types for Electron's Node 24                        |
