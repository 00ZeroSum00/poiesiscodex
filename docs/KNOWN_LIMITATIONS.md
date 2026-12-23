# PoiesisCodex 1.3.1 — known limitations and future backlog

Written at the Phase 16 gate (21 December 2026) and brought up to date at the Phase 17 gate (P17-07), the Phase 18 gate (P18-07, 22 December 2026) and the Phase 19 gate (P19-07, 23 December 2026). This page says what release 1.3.1 does **not** do, so nothing here is a surprise. Feature-by-feature status with evidence: `TRACEABILITY.md`. Security limitations in detail: [`SECURITY.md`](SECURITY.md#known-limitations). Test coverage and what each check could not cover: `TEST_REPORT.md` (neither is in shared copies).

## What 1.3.1 is

One owner, on this PC: the Docker edition in Docker Desktop on Windows 11, at `http://localhost:3230`, reachable only from this computer. Writing, planning, the Codex, musings, search, review, import and export work with no internet and no AI. Local AI through the existing Ollama is optional; cloud AI is off unless the owner turns a provider on.

## Known limitations

**Installation and operation**

- **Docker edition only.** No Windows installer, Windows service, tray app, or native macOS/Linux edition (DST-001, -002, -005, -007, -010 Partial or Deferred; DST-014…018 in the backlog). Docker Desktop has to be running, which in practice means the owner is signed in to Windows.
- **This computer only.** No access from other devices on the network, no HTTPS, no reverse proxy (ADR-133). Changing that is a separate, approved step, because it touches the firewall and the sign-in protections (SECURITY).
- **Tested on Windows 11 only** (DST-004). macOS and Linux have not been run.
- **Backups** are not encrypted, and are kept in one folder on the same computer (you choose it at setup). A second copy somewhere else (an external drive) is up to the owner. A backup can't be opened without `.env.production`: keep a copy of it apart from the backups.
- The daily backup only runs while the owner is signed in and Docker Desktop is running. Settings → System warns when the last good backup is more than 26 hours old.
- The backup log written by Task Scheduler shows “…” as `ΓÇª`: Windows PowerShell writes it in the console's older encoding. Cosmetic only.
- Performance was measured on this PC (TEST_REPORT P16-06): a 150,000-word novel opens in about 0.2 s warm and 0.7 s just after a restart. Other hardware, very long single scenes and several such novels in one series were not measured. Model generation speed depends on Ollama and the model; no figure is promised.

**Features**

- **No reset by email** (by design): a lost password is reset with a command on the computer PoiesisCodex runs on (`pnpm prod:reset-password`, from 1.2.0).
- **No sharing.** One owner account; inviting family members as editors or viewers is not built (COL-001…003, deferred by the owner).
- **Extraction from text** (EXT-001, Partial): Codex entries and outlines, not beats or scene summaries. AI-assisted structured extraction is not built (EXT-002).
- Names in chats are listed on Codex entries only when switched on for the novel, up to the newest 200 (WSH-009). A model may ignore the answer length asked for. Genre/style presets as separate bundles are not built (PRM-011); prompt inputs with defaults cover tone and length.
- **Export**: Word, EPUB, PDF, Markdown, HTML, project data and full project bundles. EPUB files are checked by this project's own tests, not by EPUBCheck (the W3C's tool, which needs Java); they carry no fonts and only the cover as a picture (IO-009). PDF files hold Latin, Greek, Cyrillic and Vietnamese letters only (others show as empty boxes and are named), don't split words at line ends, carry no pictures or tagged structure for screen readers, and are not made for print shops (no bleed, crop marks or PDF/X).
- **Graph**: relations are not made by dragging, a saved PNG is at most 16 million pixels (a very large graph comes out less sharp; SVG has no such limit), and at most the 2,000 strongest appear-together lines are drawn at once. Moving a graph of 1,000 entries is smooth in Chromium browsers (Chrome, Edge); in WebKit without graphics acceleration it ran at 11–16 frames a second.
- **Mentions** are found by names and aliases with fixed rules (whole words, simple English plurals); nicknames or pronouns are not recognised unless added as aliases.
- **Family links and appear-together links are never sent to an AI model** (ADR-131); that needs the context engine's permission and story-order rules first.
- **Research PDFs** that are scans have no searchable text (no OCR). Web addresses in citations are never fetched.
- In the writing view, scenes load as you approach them and stay loaded until you leave; scrolling through a whole act keeps that act's scenes in the page.

**Accessibility**

- Every screen and tab passes automated WCAG 2.x A/AA checks (axe) in light and dark themes, at four sizes, in Chromium and WebKit. There has been no manual review with a screen reader; reading order and wording are only checked by the tests that use them.

**Dependencies**

- `pnpm audit` on 22 December 2026 reports nothing in the development version (P18-01). Production 1.1.0 gets these updates with 1.2.0; until then it runs Next.js 16.5.1, whose advisories are fixed in 16.5.2, and is reachable only from this PC. Each dependency change needs the owner's approval. Run `pnpm audit` again before any upgrade.

## Future backlog

Nothing below is scheduled until the owner approves it, one phase at a time.

**Recorded ideas (priority Later)**

- Distribution: Windows installer, start with Windows, background service, tray, update mechanism (DST-014…017); native macOS and Linux (DST-018).
- Sharing: roles and invited accounts, novel and series sharing (COL-001…003), live co-editing (COL-004), teams (COL-005), sharing prompts (PRM-014).
- AI: direct adapters for hosted providers (AI-004).
- Story checks (REV-008, P19-02): a scene is compared with the Codex and earlier scenes of the same novel, not with other books of the series and not with itself. A model can miss a contradiction or report one that isn't: findings are possibilities. **Show in the scene** selects the quote's longest paragraph when it spans several. How well a check works depends on the model; only pretend models have been used with the finished screen.
- Search by meaning (CTX-013, P19-04): only through Ollama; tested with pretend embedding models only, so how good the results of a real one are is not known yet. There is always a closest text, also when nothing fits. Scene titles and summaries, aliases, custom fields and progressions are not read. If the model behind a name in Ollama is replaced by another of the same size, choose **Read everything again**. The switch is not part of an exported project.
- Previewing a story check of a very long novel takes a few seconds (7 s for 300 scenes with 6,000 entries and musings); choosing some chapters is quicker. The first index for search by meaning is slow on purpose: about half an hour for a library that size, plus the model’s own time.
- Working tabs (UI-016, P19-05) belong to one browser: another browser or device has its own. After a reload the page is shown, not the entry that covered it; its tab is still there. A chat message that wasn’t sent is kept while the novel is open, not after a reload.
- The installed app (UI-015, P19-06) is a window on the running server: with Docker stopped it shows the browser’s own “can’t connect” or “offline” page, not one of ours (ADR-152). Edge and Chrome on this computer; Firefox on Windows was not tested.
- World: a universe or world level above series (LIB-013); in the graph, relations made by dragging.
- Media and voice, each to be scoped on its own if wanted (EXN-009): dictation (Whisper), read-aloud (Piper), image generation (ComfyUI).
- Not planned, by the owner's decision: integrations with outside writing tools such as Obsidian (ADR-132).

**Maintenance**

- Review and apply dependency updates (with approval), then `pnpm verify`, `pnpm test:e2e`, `pnpm test:rehearsal`, `pnpm test:upgrade` and an upgrade.
- Before each production upgrade: read the CHANGELOG, check that the last backup is recent, run `pnpm prod:upgrade`.
