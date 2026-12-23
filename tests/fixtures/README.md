# Synthetic fixtures

All fixture content is original and synthetic. **Never** add real manuscripts here (CLAUDE.md rule 6).

## `synthetic-library.json`

Validated by `schema.ts` and `tests/unit/synthetic-fixture.test.ts`.

| Item                                                                                                                    | Purpose                                                                  |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Series **The Salt Ledger**: _Tidewater Oath_ (book 1, three acts, 12 scenes) and _The Lantern Tithe_ (book 2, 3 scenes) | Shared series Codex; cross-book story order                              |
| Standalone **Orchard of Clocks**                                                                                        | Standalone project in the library                                        |
| Unrelated **Glass Harbor** with its own character named _Mira_                                                          | Context isolation: a same-named entry from another novel must never leak |
| **Mira Vell** progressions: base guard → exiled at `to-s05` → captain at `to-s12` → loses an eye at `lt-s02` (book 2)   | The master plan's story-state fixture (MP§8), plus a later-book event    |
| Alias **Vell** shared by Mira and Torin                                                                                 | Ambiguous alias → reviewable candidate, never an arbitrary assignment    |
| **Miravel Gate** location                                                                                               | Longest-match: "Miravel" must not be detected as "Mira"                  |
| `to-s06` with `aiExcluded: true`                                                                                        | Excluded scene must never reach AI context                               |
| Entry with `aiVisibility: "never"`                                                                                      | Hidden entry                                                             |
| Entry with `aiVisibility: "manualOnly"` plus manual scene references                                                    | Manual-only visibility and manual reference provenance                   |
| Archived snippet                                                                                                        | Archived content must not reach AI context                               |

### Leak markers

Text that must never appear in a given context carries an uppercase marker (`LATER-BOOK-MARKER`, `EXCLUDED-SCENE-MARKER`, `HIDDEN-ENTRY-MARKER`, `ARCHIVED-SNIPPET-MARKER`, `UNRELATED-NOVEL-MARKER`). Context-engine tests (Phase 8) assert by searching assembled context for these markers. `expectations.markersNeverInSceneLocalContextBefore[].untilSceneId` is the first scene at which the marker may legitimately appear in scene-local context of the series; `null` means never.

### IDs

Fixture IDs are readable slugs. Seeders map them to stable UUIDs (`pnpm seed:demo` derives a version-8 UUID from the workspace and slug, which keeps it idempotent) and must not rely on slug order for story order.
