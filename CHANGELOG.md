# Changelog

All notable changes to PoiesisCodex. Dates are UTC.

## [Unreleased]

- **Installing with Docker**: name any place for your backups, such as your Documents folder, and setup makes the folder `PoiesisCodexBackups` there. Existing installations keep theirs.
- **Licence**: free for noncommercial use under the PolyForm Noncommercial License 1.0.0, with permission to sell the books you write ([LICENSE.md](LICENSE.md), [WRITING-PERMISSION.md](WRITING-PERMISSION.md)).

## [1.3.1] — 2026-12-23

No database updates.

- **Codex mentions** in the text have a solid underline instead of a dotted one, slightly lower and unbroken. A name that could be more than one entry keeps its dashed line.
- **Fixed**: in Library → Research and Images, the add button no longer moves when the storage bar beside it loads.
- **Installing on another computer**: setup asks where backups should go (or takes `--backup-dir <folder>`), needs only Docker and Node.js (`node scripts/prod-setup.ts`), and shows commands that fit how it was started. Existing installations keep their settings. New [installation guide](docs/INSTALL.md) for Windows, macOS and Linux; the README is for anyone now.
- `pnpm share:copy <folder>` writes the source without its history and private records, and checks it for personal details, keys and broken links. It uploads nothing.

## [1.3.0] — 2026-12-23

Let a local model look for contradictions in your story, search by meaning, keep your work in tabs, and give PoiesisCodex its own window.

### Phase 19 — story checks, search by meaning, working tabs, install as an app

- **Story checks** (Review → Checks): choose scenes and a local model, see exactly what will be sent, and let it compare scenes with the Codex as it stands at that point and with earlier scenes. Possible contradictions are listed with both quotes, links to both passages and your decision on each. It changes nothing in the text or the Codex, never sends hidden or later text, can be stopped and continued, and rests between answers. One database migration (`story_checks`, three new tables).
- **Search by meaning** (Search → By meaning): with an embedding model in Ollama on this computer, finds passages that say something similar in other words. Off until switched on for a novel in its Settings → Search. Texts are read in the background, with pauses; text hidden from AI is never read. Story checks then also find earlier passages by meaning. Migration `passage_vectors`: three new tables.
- **Working tabs**: keep scenes, Codex entries, musings and chats in a row of tabs above the page (a list on phones), reorder them, and come back to the same place in the text.
- **Install as an app**: Edge and Chrome can give PoiesisCodex its own window and icon; the steps are in Help.
- Unsaved changes of a Codex entry are now kept on this device and sent again when the server can be reached, as scenes and musings already were. Before, they were lost if the entry was closed while the server was unreachable. Text still being saved keeps being sent after you leave its page, and the footer says so everywhere in the novel.
- **Fixed**: pressing Stop in the first moment of an answer could leave the model working until it finished. Affected chats and drafts as well.

## [1.2.0] — 2026-12-22

Change or reset your password, export as an e-book or a PDF, keep the graph as you arranged it, and choose how long chat answers are. Upgrade with `pnpm prod:upgrade` (it backs up first). Three database updates, each only adding; your existing content, project files and backups keep working.

### Phase 18 — password, upkeep, graph and chat extras, EPUB and PDF (2026-12-22)

- **Production starts whenever Docker starts**, even if its containers were stopped by hand before. After an upgrade or recovery that stopped part way, the app still stays stopped until that is settled. No database migration.
- **Change your password** in Settings → **Password and sessions** (it was “Sign-in sessions”): it needs the current one, and every other browser is signed out. **Lost it?** `pnpm prod:reset-password` on this PC prints a link that works once, for 30 minutes, to set a new one in the browser. No email. No database migration.
- **Updates**: Next.js 16.5.3 (its 16.5.2 fixed several security problems), better-auth 1.7.31, Tiptap 3.35.3, Floating UI 1.8.1, drag and drop 4.0.1, and development tools; `mysql2` 3.25.0, so `pnpm audit` reports nothing.
- **Graph**: the places you drag entries to are kept between visits, in backups and in project files. **Reset layout** asks before letting them go. **Save as image** makes a PNG or SVG of the whole graph or of what is on screen, with a legend. One database migration (`graph_places`, one new table). Project files are now format 5; older ones still import, but 1.1.0 and earlier can't open new ones.
- **Chat**: choose an **Answer length** (short, medium, long or a number of words). New prompts for **Character names**, **Place names** and **Titles**. **Names in chats** can be listed on Codex entries, switched on per novel; they never count as mentions in the text. One database migration (`chat_mentions`, one new column).
- **Export → E-book (.epub)**: the whole novel, an act, a chapter or a scene, with the same choices as Word; the whole novel gets its cover, a title page and a contents page.
- **Export → PDF**: **Manuscript** (A4 or Letter, double-spaced) or **Book** (A5, 5 × 8 or 6 × 9 in), with title page, contents, page numbers and embedded fonts; made in the background. New dependencies: `pdfkit` 0.21.0 and `fontkit` 3.1.1 (both MIT). One database migration (`pdf_exports`, one new table).
- **Fixed**: opening a Codex entry or musing no longer saves it, which could report a conflict nobody caused when it was open in two tabs. Project files from the earliest formats open again.
- **Fixed**: on small screens, a link in an open Codex entry or musing now closes it, so the page it leads to is visible.

### Design refinement (2026-12-22)

- **Look and feel only; nothing works differently.** Clearer edges on fields; matching dropdowns, tick boxes and sliders in both themes; a properly dark backdrop behind dialogs and search; plainer filters and Review totals; the same page width across the World tabs; buttons that show when they are pressed or not yet available. No database migration.
- **Short messages** (“Saved as version 2.”) appear at the bottom centre, or under the top bar on a phone, so they no longer cover a form’s Save button.
- **On a phone**: the top bar no longer overlaps, books in a series have room for their titles, and graph and chronology filters sit two to a row.

## [1.1.0] — 2026-12-22

The owner's feedback on 1.0.0: Musings, book numbers, more family roles, an interactive graph. Upgrade with `pnpm prod:upgrade` (it backs up first). Two database updates; your existing content, project bundles and backups keep working. Installed on the owner's PC on 2026-12-22.

### Phase 17 — owner feedback (2026-12-21 … 2026-12-22)

- **Snippets are now called Musings** everywhere you read the word: the sidebar tab, buttons, dialogs, messages, search, the context preview and chat, History and storage, Help and the user guide, and exports (`musings.md`). Nothing else about them changed. Prompts that use `{{snippets}}` keep working; `{{musings}}` is the new name, and the material sent to a model is marked `musing`. Old links with `?openSnippet=` still open a musing. Backups and project bundles are unchanged, so older ones still open. No database migration.
- **Book numbers in a series**: give a book its own number on the series page (the **No.** box) or in its settings: 0 for a prequel, 1.5 for a novella, gaps allowed. The library shows “Book 1.5”; without a number it still shows “Book 2 of 3”. Two books of a series can't share a number. The reading order (the ↑ ↓ buttons) still decides story order. Moving a book out of its series clears its number. Project bundles are now format 4 and carry the numbers; older bundles still import. Database: `series_book_numbers` migration (one optional column).
- **Interactive graph** (World → Graph): entries settle into place by themselves; drag them, move around and zoom. One colour, shape and icon per entry type, checked for colour-blind readers in light and dark, and **Emphasise** draws chosen types larger. **Links** shows your relations, who appears together in scenes (dashed, thicker with more shared scenes, with a minimum), or both. Clicking an entry opens it on its Mentions; clicking an appear-together line lists the shared scenes with excerpts. The list view shows the same. Entries are no longer filled with their own label colour in the graph. No database migration.
- **Chat answers no longer stop mid-sentence without a word**: answers may now be up to four times as long (up to 4,096 tokens, about 3,000 words, depending on the model's context; it was always 1,024). If one still reaches its limit, the chat says so and **Continue** gets the rest. An empty answer, such as from a thinking model that used its whole limit thinking, is explained instead of left blank. After **Send**, the new answer stays in view (it could end up out of sight above the message box). No database migration.
- **Mentions grouped by Act · Chapter · Scene**: an entry's Mentions tab lists each mention under its act, chapter and scene in story order (by book first in a series), with the excerpts under each scene; musings and Codex text come after under **Elsewhere**. A mention still opens Write at the place.
- **Appear-together data** for the graph: for the entries a novel's graph shows, how many of the novel's scenes two entries share, by their names in the text, references on the scene or point of view (archived scenes, summaries and musings don't count), and which scenes, with excerpts. Worked out when the graph opens; never stored, never made into relations, never sent to an AI model. No database migration.
- **More family roles** on Codex relations: step-parent and stepchild, grandparent and grandchild, aunt or uncle and niece or nephew, sibling, half-sibling, step-sibling, cousin, and engaged, married and divorced beside partner. Each side keeps the word chosen for it, so a link can read “Son of” on one entry and “Mother of” on the other: the **Family role** list is grouped (Parents and children, Siblings, Partners, Extended family) and, once a role is chosen, you pick the words each side reads (**Ben is** “Son of Ada”, **Ada is** “Mother of Ben”); changing the role keeps them. A biological parent now reads **Parent of** / **Child of** (adoptive, other and step say so). A grandparent or aunt/uncle link that the parent links contradict is marked with a warning. Family trees still place people only by parent links (step-parents drawn with a finer dashed line); entered siblings are drawn beside the person (full, half, step), partners carry their status (“wife of Eli, ex-wife of Fen”), and cousins, grandparents, aunts and uncles entered directly are listed under **Other relatives**. The graph legend and labels use the same words. Project bundles (format 4) carry the roles and words. Database: `family_roles_extended` migration.

## [1.0.0] — 2026-12-21

First production release (approved 2026-12-21), installed on the owner's PC (Docker Desktop, `http://localhost:3230`, reachable only from this computer). It includes every phase below. What is deliberately left out, what is unfinished and what comes next: [`docs/KNOWN_LIMITATIONS.md`](docs/KNOWN_LIMITATIONS.md). Feature-by-feature status: `docs/TRACEABILITY.md`. Phase 15 (integrations with outside tools) was not built, by the owner's decision (ADR-132).

### Phase 16 — deployment and operational acceptance (2026-12-20 … 2026-12-21)

- **Version and system status**: Settings → System shows the version, database updates, disk space, the last backup and any warning (owner only).
- **Production stack** in Docker Desktop: `pnpm prod:setup` installs it with new secrets that are never printed, a database with no outside port, a read-only app container, and a one-time owner token (`pnpm prod:owner-token`).
- **Backups** to `D:\PoiesisCodexBackups`: `pnpm prod:backup`, run daily by Windows Task Scheduler; keeps 7 daily, 4 weekly and 6 monthly; failures, overdue backups and a filling drive are shown in the app. A warning when every account on the PC can read the backup folder, with the command that limits it to the owner.
- **Upgrade and recovery**: `pnpm prod:upgrade` backs up first, applies database updates once and checks the new version before switching; `pnpm prod:recover` puts a backup back after an isolated check, keeping what it replaces.
- A full disk now answers “The server's disk is full …” (507) instead of a server error, and leaves no half-written file.
- Background mention indexing no longer slows to a crawl after many new Codex entries (one re-index per change of rules, queued in batches).
- Checks: an operational rehearsal (`pnpm test:rehearsal`: install, restart, database outage, no Ollama, no internet, full disk, upgrade, backup and recovery, production security review), a performance benchmark on a 150,000-word novel (`pnpm test:benchmark`), an accessibility sweep of every screen in both themes, and feature traceability (`pnpm traceability`).
- Database: `backup_runs` migration (one table).

### Phase 14 — Atlas, chronology, knowledge graph and genealogy (2026-12-19 … 2026-12-20)

- **Calendars** per novel, Gregorian or your own (months, eras).
- **World → Chronology**: story events (births, deaths, marriages and others) on a timeline and in a table, linked to Codex entries and scenes, with filters.
- **World → Atlas**: maps from your images, with layers, markers and regions linked to Codex entries; zoom and pan by mouse or keyboard.
- **Family roles** on Codex relations (parent: biological or other; partner), with checks against impossible ancestry.
- **World → Graph**: the relations you entered, as a graph and as an equal list, with filters and keyboard movement.
- **World → Family trees**: ancestors and descendants of a person, with partners and life years.
- Project bundles (format 3) carry all of it; older bundles still import.

### Phase 13 — images, research and Personas (2026-12-14)

- **Personas**: four built-in AI personas in original wording, your own copies and new ones, a model per persona.
- **Images and maps** library: folders, tags, captions, alt text, scope by novel, series or account, usage shown.
- **Research** library: PDFs, Word, Markdown, HTML and text with citation details, searchable text by page, a reader view; never used as AI context unless you choose a passage.

### Phase 12 — authorization review and feature-complete UX (2026-12-14)

- **Details history** for each scene in Write: every change to title, subtitle, summary, status, point of view, labels and AI setting, with before and after, and **Undo this change**.
- **Delete permanently** archived acts, chapters and scenes, and Codex entries and snippets in the new **Trash** list, from **Settings → History and storage** (owner only). You see what goes with it and which links are cleared first.
- **Chat**: add a whole chapter or act, find Codex entries by name, type, tag and category and choose all shown, and fill in the prompt's inputs. Two new built-in chat prompts: **Plot problems** and **Worldbuilding**.
- **Templates** can keep a novel's labels, its own Codex fields and its writing and export defaults; **New novel → Start from** uses them.
- **Help** inside the app, from the user guide, with search.
- The Library's **Prompts** tab shows your prompt library (it still said prompts would arrive in Phase 8).
- Every dialog has a close button; the Write details button says what it will do on small screens.
- Security: a test now checks every API route for sign-in, origin and workspace isolation; Codex tags need the version shown to rename or delete.
- Database: `scene_detail_history`, `novel_templates` and `codex_tag_version` migrations (one new table, two new columns).

### Phase 11 — import, export and history (2026-12-13)

- **Import a manuscript file** from Plan: Word (.docx), HTML, Markdown or plain text, up to 20 MB. See what is kept and what is not (images, tables, footnotes, comments, tracked changes, fields and more are listed with counts); choose what each heading level becomes and what starts a new scene; check the resulting acts, chapters, scenes and word counts; import after what exists. Macros are never run and nothing is downloaded. The original file is kept and can be downloaded again.
- **Export** adds a web page (.html) of the manuscript, and **Project data**: Codex (Markdown and JSON), snippets, your own Workshop chats and novel details, one at a time or together in a ZIP with a manifest. Never passwords, keys or AI settings.
- **Settings → History and storage**: revision counts, archived items with restore, import history, and optional removal of old automatic revisions (off by default; checkpoints, named revisions and safety copies are always kept).
- Database: `import_history` and `revision_retention` migrations (new table, new enum values, one optional setting).

### Phase 10 — manuscript review and analytics (2026-12-13)

- **Review** page: words, pages, reading time, acts, chapters and scenes; words by act, chapter or scene; an appearance heatmap of Codex entries by scene (point of view, manual references and detected mentions shown apart); characters per scene with crowded scenes and long absences; a subplot and label matrix. Click a scene to open it in Write, an entry to open it in the Codex panel.
- Every chart can be shown as a table and downloaded as CSV (safe from spreadsheet formulas).
- Scenes whose mentions are still being counted are shown as such; the page reads again until they are done. Counts come from stored totals, not from re-reading the manuscript. No database migration.

### Phase 9 — AI writing, Workshop chat and extraction (2026-12-13)

- **Write with AI** in the editor: write a beat, rewrite a selection (expand, shorten, rephrase, as instructed), draft a scene summary. Preview first, stop any time; drafts are applied only when you choose, after a **Before AI text** checkpoint, as one undoable change; a changed selection is never overwritten; failures change nothing; undecided drafts come back.
- **Names not in the Codex** are listed under a draft, to add after review.
- **Workshop → Chat**, also beside the manuscript in Write: conversations with preview before every message, chosen scenes, entries, snippets and earlier messages, streaming, stop, alternate answers, rename, pin, archive, delete, Markdown export. Answers are shown safely (no HTML; only web links).
- **Extract** Codex entries or an outline from a chat answer or a snippet: fixed rules, every item reviewed, duplicates and existing names refused, all added together after what exists.
- Database: `ai_writing_chat` migration (chat tables; new nullable columns on generation runs; new revision reason).
- Opt-in `pnpm test:ai-gate` checks the Phase 9 gate with a real local model.

### Phase 8 — context engine and prompt library (2026-12-13)

- **Prompts** page: built-in prompts for scene beats, summaries, expand / shorten / rephrase / rewrite as instructed, and Workshop chat (brainstorm, character interview, line editing, continuity check, developmental feedback), plus components and a persona; copies for all novels, a series or one novel; a safe template language with checks (line and column); inputs; versions with history and restore; defaults per novel, series and all novels; export / import as JSON.
- **Workshop → Context preview**: exactly what a model would receive for a task, every source with its reason and status, a size estimate against the model's limit, the full messages; **Run** sends exactly that, refuses if anything changed since the preview, and shows the answer as a draft only.
- The context respects Codex AI settings, hidden fields and progressions, scenes and sections excluded from AI, archived items and story order (no later scenes or books).
- Ollama runs now receive the context size (`num_ctx`), so long prompts are not cut silently.
- Database: `prompts_context` migration (new tables; new nullable columns on generation runs).

### Outline templates (owner request, 2026-12-13)

- New built-in outline templates: **Seven-point structure**, **Save the Cat! beat sheet**, **The hero's journey** and **Freytag's pyramid**, with original descriptions; each beat becomes a chapter with suggested scenes.
- The template dialog's add buttons now include their visible text in their spoken name (accessibility fix).

### Phase 7 — AI provider gateway (2026-12-13)

- **Settings → AI models** (owner): connections to **Ollama** and **OpenAI-compatible** local servers; test connection; discover installed models with their context window, size and abilities; per-model settings (name, limits when the provider does not report them, default parameters); switch models off; **collections**.
- **Model picker** with search, collections, connection, local/cloud and availability.
- **Try a model**: stream an answer, stop it, see status, timings and token usage. Output is a draft shown on that page only.
- Safety: only addresses listed in `AI_LOCAL_ENDPOINTS` can be contacted; metadata and other local services are refused; no redirects; cloud off by default and per-connection consent when allowed; never a fallback to another model; API keys encrypted with `DATA_ENCRYPTION_KEY` and never returned; prompts are not stored or logged.
- Generations queue per connection (one at a time locally by default); a generation running during a restart is marked interrupted and never resent.
- Database: `ai_gateway` migration (new tables only). New settings `AI_LOCAL_ENDPOINTS`, `AI_MOCK` (tests only).

### Phase 6 — planning completion and release R1 (2026-12-13)

- **Search** (Ctrl/⌘+K) across scene prose, titles and summaries, Codex entries, snippets, novels and series; this novel, this series or the whole library; opens a scene at the match. Trash is never searched.
- **Matrix** view in Plan: scenes against Codex entries (by type, category or tag), labels or POV, with POV / linked / mentioned cells, swap and click-through.
- **Card settings** in Plan (size, arrangement, summaries, mentions); cards show the Codex POV character.
- **Create from outline**: paste headings or a nested list and preview the acts, chapters and scenes before they are added.
- **Word (.docx) export** with act titles, chapter subtitles and scene summaries as options; **export defaults** per novel.
- **Project bundles**: export a novel or a whole series as one checked `.poiesis.zip` (outline, prose, history, Codex, snippets, labels, pictures); **Import** from the library as a new project after a preview. Altered or damaged files are refused.
- **Coloured highlights** and a **timeline** beside the manuscript with highlight navigation.
- **Crop editor** for Codex pictures; Tracking anchors can be picked in any book of the series; panel **Open in the main area**; Write keeps the text column readable beside a pinned panel.
- An outdated database (migrations not run) is reported plainly as "run `pnpm db:migrate`" instead of a generic error.
- Accessibility: axe checks and keyboard paths for every new screen at four widths in Chromium and WebKit.
- Database: `search_export` migration (search text, trigram indexes, export defaults); existing prose is indexed by a background job after the upgrade.

### Phase 5 — Codex and Snippets (2026-12-13)

- **Codex**: characters, locations, items, lore, subplots and other entries, each belonging to one novel or to a whole series (shown in every book of it). Aliases, categories, colours, tags, pictures (square, centre-cropped), descriptions, research notes and web links.
- **Custom fields** (text, rich text, choice, entry link) with a field manager that warns before changing or deleting fields that hold values.
- **Relations** between entries, both directions, checked so they never cross from one book into another.
- **Mentions**: names and aliases are found in scenes, summaries, snippets and other entries by background indexing; counts, a timeline and excerpts per entry; jump to the text; shared names shown as candidates, never guessed; refresh. Mentions are **highlighted in the manuscript editor**; Ctrl/⌘+click opens the entry.
- **Story state**: changes to an entry anchored at a scene; see an entry as the reader knows it at any scene, never including later events; warnings for archived anchors.
- Scene **point-of-view character** and **Codex references** in Plan and Write.
- Moving an entry between a novel and its series, and taking a novel out of its series, show the impact first and offer copy or detach; nothing changes silently.
- History, checkpoints and restore for entries and snippets (stored immutably).
- **Snippets**: notes with autosave, local recovery and conflict protection, star, pin, categories, history, copy and Markdown/text export.
- **Panel**: entries and snippets open beside the page — floating, pinned (resizable) or split — and in a drawer on small screens.
- Database: `codex` migration.

### Phase 4 — manuscript editor, autosave and revision safety (2026-12-12)

- **Write** workspace: the manuscript as a column of scenes (scene, chapter, act or whole novel) with a contents list, chapter headings and scene dividers from the outline, and scene editors loaded as you scroll so long chapters stay fast.
- Rich text with a formatting bar and a `/` menu; **scene beats** (planning notes, not prose) and **sections** (named, coloured, collapsible, movable, with their own counting, export and AI-visibility settings).
- **Autosave** with a copy kept in the browser until the server confirms it: recovers after a crash, a closed tab or a server outage; retries by itself; never shows Saved before the server has the text.
- **Conflicts** between windows or computers are stopped, not overwritten: keep mine (the other is kept in history), use the saved version, compare or download.
- **History**: automatic copies every 10 minutes and before restores and splits, named checkpoints, preview, compare with current and restore.
- **Split scene at cursor**; duplicate a scene now copies its text.
- Word counts (one multilingual algorithm, prose only) in the editor, the details panel and on Plan's scene cards; pages and reading time with adjustable settings.
- Display settings (font incl. Literata, Source Serif 4 and OpenDyslexic, size, width, paragraph style, alignment, line spacing, scene divider), focus mode and full screen.
- **Export** to Markdown or plain text (novel, act, chapter or scene), leaving beats and excluded sections out unless asked.
- Server: content, revision, split and export APIs; schema validation of every save; unreadable stored text is quarantined and kept; revisions are immutable in the database.
- Demo seed now includes each demo scene's prose.
- Database: `manuscript` migration.

### Style update — logo palette and icons (2026-12-12, owner request)

- New look based on the PoiesisCodex logo: a deep indigo **dark theme ("Codex night") is now the default**, with a cyan → violet → magenta gradient on primary buttons, the wordmark and a line under the top bar. The light theme is now a matching pale lavender with violet accents. All colours still meet the contrast targets (tested).
- The logo appears on the sign-in and setup pages; its emblem is the top-bar mark and the browser icon.
- The owner's icon set is used for workspace navigation (Plan, Write, Workshop, Review), library and panel tabs, toolbar and primary buttons, settings/theme/account buttons, and empty and placeholder screens.
- Database: `theme_default_dark` migration (default for new accounts only).

### Phase 3 — story structure and planning (2026-12-12)

- Plan workspace with **Grid** (acts, chapter columns, scene cards) and **Outline** (indented list with full summaries) over one shared outline; the chosen view and summaries setting are saved per user.
- Acts, chapters and scenes: add, insert after, edit (title, subtitle, summary; scenes also status, point of view, labels and an AI-exclusion flag), duplicate, split a chapter or act, automatic numbering of untitled items.
- Rearranging by drag and drop and from each item's menu without a mouse (Move up/down across chapter and act edges, Move to… with destination and position), announced to screen readers.
- Search, label and status filters; collapsible acts and chapters remembered per novel.
- Archive and restore for acts, chapters and scenes, keeping content and order; an archive manager that restores into a chosen chapter or act when the original is archived too.
- Coloured scene labels per novel (ten named colours that meet contrast in both themes).
- Outline templates: three built-in (three acts, four parts, blank start) and your own, saved from a novel's outline; applying one appends.
- Conflict handling: changes made elsewhere are reported, not overwritten; edit dialogs keep your typing and offer Save my version or Discard.
- Server: structure, label and template APIs with ordered rank keys, per-novel locking, version checks, idempotent creates, content-free audit events; purging a novel removes its outline.
- Demo seed now includes the demo novels' outlines.

### Phase 2 — library and series (2026-12-12)

- Library with Novels, Series and Prompts tabs: create novels and series, search, status filter, active/archived/trash views, manual or sorted order, grouping by series or status, grid or list. View choices are saved per user. First-visit welcome with the first steps. Original generated placeholder covers.
- Series: reading order with keyboard-accessible move up/down, add existing or new books, remove books, details and cover.
- Covers for novels and series: upload (JPEG/PNG/WebP up to 10 MB), crop to 2:3 with accessible zoom and position sliders, alt text, re-crop later, remove. Images are re-encoded, which strips camera and location data.
- Archive, trash and restore for novels and series; permanent deletion only from the trash, by typing the title; restoring a book of an archived series asks before taking it out of the series.
- Project shell for each novel: back to library, project switcher, Plan/Write/Workshop/Review (each says which phase fills it), novel settings (metadata, cover, writing defaults, archive and trash), resizable and collapsible resource panel (a drawer on small screens), footer save state.
- Server: novel, series and asset APIs with workspace isolation enforced in services and database (composite same-workspace foreign keys), optimistic concurrency, idempotent creates, audit events, keyset pagination.
- Durable background jobs in the app process: deletes replaced cover files after an hour, cleans up interrupted uploads and expired request records.
- `pnpm seed:demo` adds the synthetic demo library (optional, idempotent).
- Fixes: preferences now load right after signing in without a page reload; preference saves survive an immediate reload; the production build ships `sharp`'s native libraries and checks they load.
- User guide started (`docs/USER_GUIDE.md`).

### Phase 1 — app shell, database and account baseline (2026-12-12)

- Next.js 16 app (standalone output) with the PoiesisCodex visual identity: design tokens, light/dark/system themes saved per user, self-hosted Atkinson Hyperlegible Next and Literata fonts, original logo.
- PostgreSQL schema baseline (Prisma 7): accounts, sessions, owner setup tokens, preferences, workspace and membership, append-only audit log, job table; constraints and an immutable-audit trigger.
- One-time owner setup (`pnpm owner:setup-token`), no default account, no sign-up. Sign-in and sign-out, 7-day sessions, "Sign out everywhere".
- Security baseline: origin (CSRF) checks on every write, per-account lockout and per-IP limit on sign-in, nonce-based CSP and security headers, JSON-only bodies with size limits, consistent error envelope with request IDs, content-free structured logs with redaction, audit events.
- App shell with top bar, theme and account menus, settings (appearance, sessions), empty library that says it arrives in Phase 2, 404 and error pages. Shared accessible UI primitives.
- Health (`/api/health`) and readiness (`/api/ready`: database, migrations, disk).
- `pnpm backup` (consistent snapshot dump, asset copy, manifest, checksums) and `pnpm restore` (isolated, verified restore).
- Production `Dockerfile` (non-root, standalone) and `compose.yaml` (database without host port, one-shot migrations), verified locally.
- Tests: unit, integration (real PostgreSQL), ops (backup/restore, restart persistence) and Playwright (Chromium + WebKit at four widths with axe checks).
- Security fix: `effect` raised to 3.22.6 under Prisma (GHSA-7589-6fvf-x4pw).

### Phase 0b — repository baseline (2026-12-12)

- Git repository with LF line endings and ignore rules that keep `.env`, data and backups out of version control.
- Pinned toolchain: TypeScript 6.0.3, ESLint 10.16 with strict type-aware rules and a client/server import boundary, Prettier 3.10, Vitest 5.1; `pnpm-lock.yaml` committed.
- `pnpm setup:env` generates local secrets into `.env` without printing or overwriting them.
- `compose.dev.yaml` for PostgreSQL 18.7 bound to 127.0.0.1:5434 (not started yet).
- Original synthetic fixture library (two-book series, standalone, unrelated same-name novel, Mira story-state fixture, leak markers) with validation tests.
- Licence-policy check and production vulnerability audit.

### Phase 0a — planning (2026-12-12)

- Requirements traceability matrix, architecture and data model, dependency pins, visual identity, decisions log, environment inspection, progress ledger and test report. Approved by the owner.
