# Roadmap

Status: Phases 1-3 are complete on `main` - the suite is green and CI gates the
image build. What remains is optional hardening and new features.

## Tracking work

- `B-xx (P0/P1/P2)` - confirmed bugs. While open, the item is listed below;
  once fixed, it moves to [docs/BUGFIXES.md](docs/BUGFIXES.md) with the fix and
  regression test.
- `T-xx (P2/P3)` - non-bug tasks, small fixes, polish and technical debt
  listed below. `P2` is user-visible or recurring; `P3` is low-impact.
- IDs are permanent and never reused. Last used: `T-21`, `B-54`. Next:
  `T-22`, `B-55`.
- Larger feature bullets are not numbered until work starts; split them into
  `T-xx` items then.

## Done

- **Phase 1 - bug fixes.** 30 confirmed bugs (data-loss guards, path
  containment, atomic uploads, error handling, text/tag edge cases) fixed and
  covered by regression tests. Details: [docs/BUGFIXES.md](docs/BUGFIXES.md).
- **Phase 2 - tests.** `tests/` grew from a security subset into a suite over
  every route and non-trivial helper: API contract, paths, auth/token scopes,
  uploads, rename/move/copy/delete, tag round-trips for every format and field,
  covers, LRC/SYLT, ZIP streaming, addons, config. CI runs `py_compile` and
  `pytest`, and the release build depends on that job.
- **Phase 3 - refactor.** `app.py` is a composition root with `create_app()`;
  routes live in `backend/routes/`, with `paths.py`, `errors.py`, `config.py`,
  `auth.py`, `library.py` and `renaming.py` as support modules. One dispatcher
  handles single-file tag writes, the folder-route pairs share a helper each,
  and one registry in `formats.py` owns the audio, image and text type lists.
  No wildcard imports remain. Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- **Docs.** The README is an overview/usage guide; deployment, addons and
  architecture are separate documents and security is consolidated in
  [SECURITY.md](SECURITY.md).
- **Frontend tests (start).** Vitest + jsdom over the pure timestamp, lyrics,
  sort, upload, API-error and version-cache utilities. `npm test` and
  `npm run build` are a separate CI job that gates the image build.
- **Frontend component, store and utility tests (T-04).** Complete: every
  component including `App.svelte`, every store and the remaining utilities
  have Vitest coverage. The suite runs 44 files / 608 tests and includes the
  regression tests for B-33 to B-47.
- **Frontend coverage and CI parity (T-05).** Complete: `npm run test:coverage`
  uses `@vitest/coverage-v8` to print a summary and write HTML/LCOV reports.
  The pull-request and main-branch `frontend` job runs the report in a
  non-blocking step and uploads it as an artifact, matching the existing
  non-blocking backend coverage step.
- **Frontend coverage pass (T-10).** Complete: closed the large gaps left by
  T-04 in `App` (73% → 90% lines), `MetadataEditor` (38% → 81%), `TreeNode`
  (59% → 88%), `Player` (69% → 92%), `ToastContainer` (59% → 94%),
  `MetadataFetcher` (77% → 97%) and `upload.store` (→ 100%). Overall line
  coverage moved from 86% to 92%. The `frontend` CI job already runs the suite;
  branch protection must list it as a required check for a failure to block a
  merge.
- **Lazy file tree (T-15).** Complete: `GET /api/files/dir` lists one folder
  with direct-child counts, and `stores/tree.store.js` caches folders per path
  so the root loads once and every folder loads on expansion. Mutations refresh
  the affected folders instead of the whole tree. Details:
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#library-tree).
- **Tree keyboard navigation (T-16).** Complete: a flat visible-row list derived
  from the lazy cache, expanded set and sort order; a cursor separate from the
  selection; a roving tabindex with focus following the cursor; arrows,
  Home/End, PgUp/PgDn, Enter and Ctrl/Cmd+Enter (open in the editor), and
  type-ahead. F2 and Delete act on the cursor row. Ctrl/Cmd+Shift+E switches
  between the tree and the right panel, and Space is reserved for play/pause.
  Typing targets and open overlays turn the tree keys off. Details:
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#tree-keyboard-navigation).
- **Metadata editor keyboard handling (T-17).** Complete: the field action
  icons are out of the tab order and every action is a shortcut on the focused
  field. `Enter` applies to the file; **holding** `Ctrl/Cmd+Enter` applies to
  the folder and **holding** `Ctrl/Cmd+Delete` deletes the field, both with a
  progress fill on the field, so a folder-wide change cannot happen by a slip.
  `Alt+ArrowUp/Down` move between fields. The hold timing is shared with the
  existing pointer hold buttons (`createHold` in `hold2confirm.utils.js`).
  Advanced tags from the file (custom fields such as `LANGUAGE`, listed under
  "Other") show the same hold progress as the built-in fields.
- **Frontend static checks.** ESLint 10 flat config (`@eslint/js`,
  `eslint-plugin-svelte` recommended rules, `eslint-config-prettier`),
  Prettier 3 with `prettier-plugin-svelte`, and `svelte-check`. Scripts are
  `lint`, `format`, `format:check` and `check`; CI runs all of them before the
  tests and build. Details: [docs/TESTING.md](docs/TESTING.md).
- **Frontend type checking.** `checkJs` is enabled in `frontend/jsconfig.json`,
  so `svelte-check` type-checks the utilities, stores, every component
  (including `App.svelte`), the entry point and the Vitest helpers. Shared
  shapes are documented with JSDoc typedefs (tree nodes, metadata, upload
  batches, player API) instead of per-file opt-ins, and CI fails on a new type
  error.
- **ARIA tree semantics (T-18).** Complete: the `.file-tree` list is
  `role="tree"` with a label and `aria-activedescendant`; every row is
  `role="treeitem"` with `aria-level`, `aria-selected`, `aria-posinset` and
  `aria-setsize`, and folders also carry `aria-expanded`. Nested lists are
  `role="group"` with `role="none"` wrappers, and the two local `svelte-ignore`
  comments in `TreeNode.svelte` are gone. Details:
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#tree-keyboard-navigation).
- **Focus containment in the dialogs (T-19).** Complete: every dialog is
  `role="dialog"` with `aria-modal`, a label, `tabindex="-1"` and a close on
  Escape; Tab and Shift+Tab wrap inside it and focus landing outside is pulled
  back. Only the topmost dialog answers Escape, so a nested editor closes one
  layer at a time, and closing returns focus to the opener. Everything outside
  the topmost dialog is marked `inert` (re-evaluated on open, close and the first
  keyboard press, since a dialog may render as a sibling of the one that opened
  it), so the browser's own Tab cannot reach the page or a dialog underneath.
  Every dialog scroll pane carries `tabindex="-1"`, because Firefox otherwise
  puts a scrollable region in the tab order. Space stays the play/pause key
  everywhere except real text entry, including over the volume slider. Details:
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#dialogs).
- **Context menu keyboard access (T-21).** Complete: `Alt+Enter` (plus
  `Shift+F10` and the context-menu key) opens the row's menu, centred on the
  row. `Alt+Enter` is the documented key because Firefox shows its own context
  menu for `Shift+F10` without firing a cancellable event. The menu is a `menu`
  of `menuitem`s with Arrow/Home/End movement, Enter/Space activation, Tab and
  Escape closing it back to the row. The Delete item keeps its hold gesture,
  now on the keyboard too. The menu flips above the pointer, is capped to the
  window and stays clear of the player bar. Details:
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#context-menu).

- **Lyrics editor rework (T-20).** Complete: one centred lyrics column beside
  the timestamps (the redundant synchronized column is gone, and with it the row
  height equalisation), the active line following playback past blank lines
  (B-50), line selection from the lyrics only (click, Shift+click,
  Ctrl/Cmd+click; the timestamp cell seeks), in-place line editing (double
  click), shifting the selection or a single line from the footer and its row,
  adding/deleting selected lines, selecting a line with Enter (the lyrics are
  real buttons, so Tab reaches them), a selection that resets whenever the
  editor opens, and an optional Follow toggle for scrolling to the playing
  line (on by default). Up/Down jump between timestamps, Left/Right nudge the
  playing line and `F`/`A` toggle Follow and the shift scope. Details:
  [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#lyrics-editor).

## Planned

### Known issues and small fixes

No open items.

### Optional security hardening

- Build hygiene: direct Python requirements are exact-pinned and updated by
  Dependabot. Run `pip-audit`/`npm audit` periodically or as a non-blocking CI
  job. Base images and Actions are pinned by digest/SHA and refreshed by
  Dependabot; the `.dockerignore`, the frontend `npm ci` install and the Node 22
  builder are done.

### Features

- **Operation journal** - record old/new tag values and rename/move/delete
  operations, as the basis for auditability and undo.
- **Undo and trash** - soft-delete into a hidden folder excluded from the tree,
  an "Undo" toast action and a history panel.
- **Batch jobs** - move folder-wide tag/cover updates out of the request into
  `POST /api/jobs` + `GET /api/jobs/<id>` with progress, cancel and a list of
  failed files. Make uploads resumable so they survive a closed tab.
- **Library-wide tag search** - filename search already covers the whole
  library (`/api/files/search`). Extend it with an mtime-invalidated tag index
  so titles, artists and albums match too, and reuse the index for reports
  (missing fields, missing covers, duplicate artist/title).
- **Multi-select** in the tree with batch actions, plus copy/paste tags from one
  file onto a selection.
- **UX and performance** - smart-rename dry-run preview with a conflict
  strategy, addon reload from Settings, responsive/mobile layout, metadata
  CSV/JSON export-import and library normalisation tools. The keyboard and
  screen-reader work is done (T-16 to T-19, T-21).
- **More audio formats** - extend `formats.py` and `tag_backends.py`.

### Housekeeping

- Backend test coverage runs as a non-blocking CI step (no threshold); see
  [docs/TESTING.md](docs/TESTING.md) for the local command and remaining gaps.
- `pytest-xdist` in CI (optional; the suite is ~5 s serial, so the gain is
  small).

### Frontend checks and tests

The frontend has a Vitest suite over the utilities, stores and components, plus
ESLint, Prettier and `svelte-check` with full `checkJs` type checking in CI.
Remaining:

- A UI bug pass now that the tests exist, so fixes can be pinned by a
  regression test.

## Out of scope

- Multi-user authentication or per-user libraries.
- Container/runtime hardening beyond the items above.
- Playback and streaming features beyond the existing single-file player:
  Range-based streaming, a play queue, next/prev navigation, shuffle/repeat and
  Media Session. Main goal is library management, not playing or
  streaming a library.
