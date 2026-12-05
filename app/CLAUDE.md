# App (Electron + React + TypeScript)

Renderer and Electron main process for Vayu. Apache-2.0. See the repo root
`CLAUDE.md` for build commands, commit rules and repo-wide conventions.

Tests run from this directory: `pnpm test` for the whole suite,
`pnpm test <pattern>` for the files matching it. Never `pnpm test -- <pattern>`:
pnpm forwards the literal `--` and vitest drops the filter, so that form runs
everything.

## Conventions

- Strict TypeScript: no `any`, no `@ts-ignore` without justification. `pnpm lint`
  runs in CI with zero errors and zero warnings, beside `pnpm format:check`; a
  rule that genuinely cannot be met is suppressed on the one line, with the
  reason in a comment.
- Component files: PascalCase `.tsx`; utilities: camelCase `.ts`.
- Feature-organized: `app/src/modules/<feature>/` (collections, console,
  dashboard, history, inbox, logs, mock-server, palette, request-builder,
  services, settings, trash, variables, welcome); shared shell and primitives in `app/src/components/`
  (layout, shared, ui). See `docs/app/COMPONENTS/index.md`. State: Zustand for UI
  state, TanStack Query for server state.
- **Imports follow `docs/app/architecture.md#import-layering`**: no value cycle,
  renderer and main apart, no `electron` under the MCP CLI. → `import-graph.guard.test.ts`
- **Import holds no parser** (#877). `app/src/services/importers/` is the batch
  ledger, the temp ids and the apply; `parseImport` is one `POST /import/parse`
  call, and every format is read by `engine/src/core/import_document.cpp`. A
  parser here would be a second reader of a document, and the engine's is the
  one that MCP clients can reach. Per-format mapping docs in
  `docs/app/import-collections/`. `ref-bundler.ts` is the one file that still
  walks a document, and it reads it through the engine (`POST /import/document`):
  inlining a `$ref` target is deterministic re-serialization, not an opinion
  about what the document declares. What the preview told the user about a file
  outlives the dialog: `import-report-store` holds each applied file's loss
  report by root collection id (#2109).
- **An Enter that acts uses `isCommitEnter`** (`@/lib/keyboard`), never a bare
  `e.key === "Enter"` (#939). An IME commits its composition buffer with Enter
  and that commit reaches the handler as an ordinary keydown, so an unguarded
  field acts on a half-composed value. The guard also refuses an Enter carrying
  Ctrl/Cmd (#935), which is the app's Send chord: a field acting on it would do
  its own thing and send the request from one press.
- **A window-level chord asks `isModalOpen()` first** (`@/lib/modal`, #935).
  Both global handlers, `Shell.tsx`'s chord map and `RequestBuilderLayout.tsx`'s
  Send / Load Test, are bound on `window`, so they fire wherever focus is. The
  predicate reads the DOM (`[data-slot="dialog-content"]` not in its closed
  state) rather than a counter, so every dialog, including one a future feature
  adds, is covered with nothing to register.
- **A chord the app listens for is a `Chord` in `constants/shortcuts.ts`**,
  matched by `matchesChord`, and every surface that displays one reads that same
  definition through `formatChord` / `chordKeys` in `lib/platform.ts` (#938).
  Hand-rolled comparisons are not a style question: `e.metaKey || e.ctrlKey`
  ignores `altKey`, and AltGr is Ctrl+Alt on European Windows layouts; `e.key`
  compared to `"1"` is dead on AZERTY. Bind a positional chord by `code`
  (`Digit1`); give the palette's ⌘K-class chords `mod: "strict"` so the other
  platform's modifier stays with the focused control; and remember Monaco eats
  what it recognises, so a chord that must work inside an editor is bridged by
  `lib/editor-chords.ts`, which re-dispatches to the one window handler rather
  than calling the action a second way. **A chord also carries its own `label`
  and belongs to a `SHORTCUT_GROUPS` entry** (#951): the Settings > Keyboard
  shortcuts panel draws every row from that registry, and
  `shortcuts.listed.test.ts` fails on a chord outside it. Every app-level chord
  has a palette command or a written excuse (`palette-parity.test.ts`). The
  panel also lists what the window never hears: the native menu's chords (zoom,
  full screen, close window, quit) and the tree's and tab strip's own keys are
  display-only `Chord`s, never passed to `matchesChord`, and the menu's
  accelerator strings come from `electron/menu-accelerators.ts`, which
  `electron/menu-accelerators.test.ts` holds equal to those chords (#3325).
- **The collection tree's key guards come from the same file**: it bails out of
  its named cases on Ctrl/Cmd so those chords reach the window, and its
  editable-target check is `isTextEntryTarget`, which is `ownsEnterKey` plus a
  plain input. One list, not two.
- **`dependencies` in `package.json` is the main process's runtime set and
  nothing else** (`electron/packaged-dependencies.test.ts`). electron-builder
  packs it, and only it, into the asar; every package Vite bundles for the
  renderer is a devDependency. See `docs/app/building.md#dependencies`.
- **The renderer reaches the engine only through `ENGINE_BASE_URL`**
  (`src/config/network.ts`). The engine refuses any request that carries an
  `Origin`, and the renderer's get through only because
  `electron/engine-origin.ts` strips it for exactly that URL; the same engine
  spelled `localhost:<port>` is outside the filter and is refused. The port is
  not a constant: the sidecar takes 9876 or the first free fallback in
  `ENGINE_PORT_CANDIDATES` (#2118), the main process hands the choice to the
  window as `electronAPI.enginePort`, and `network.ts` resolves it once at
  module load (9876 where there is no preload). The main process reads it only
  through `electron/engine-endpoint.ts`, never a literal. That module is
  also the one place a `webRequest` listener may be registered, because Electron
  keeps one per event per session (`engine-origin.test.ts`).
- **A save that fails is retried, and the failure stays on screen until it
  lands** (#1479): `useSaveManager` and the variables editor
  (`VariableTableEditor`, #3353) back off up to `SAVE_RETRY_MAX_DELAY_MS`
  through the one `saveRetryDelayMs` (`lib/save-failure.ts`), the health
  poll's reconnect branch flushes every dirty registered context
  (`queries/health.ts`), and the Dock renders `error` as **Not saved**. A 4xx
  is the exception: the engine's verdict on the payload is `final`
  (`isFinalError`, #1889), so autosave does not re-send it and the next edit is
  what tries again. A 507 (disk full, #2423) is not: `isFinalError` leaves
  every 5xx alone, so it retries on the same backoff, and the save reports
  `disk-full` (`isDiskFullError`, `lib/disk-full.ts`) - the toast stays the
  generic `Couldn't save - <engine message>`, since the engine's sentence
  already names the cause and the action. **A quit or close never discards a save silently** (#1489): `save-flush.ts`
  answers `{ saved, failed, pending, reason? }` and `flushNeedsConfirmation`
  decides whether the main process asks before the window goes; `reason` is
  `"disk-full"` only when every failure was one, and the prompt then says the
  disk is full instead of blaming the engine. Each surface reports where its
  own edit stands under its own id (`reportPending`, `reportSaving`,
  `reportSaved`, `reportFailed`, `discard`) and the Dock's status is derived
  from all of them, so no surface can clear another's failure (#3350); a
  failure that leaves no unsaved edit (a rolled-back rename or commit, a write
  that lands after its editor discarded the id) is a plain toast instead. Each
  context reports its own verdict (`SaveOutcome`: saved, failed, final, disk-full or pending) rather than the
  store reading back the one shared status. A 507 reaches that verdict three
  ways: a save that rejects with the `ApiError` (`useSaveManager`,
  `useDraftSaveContext`'s collection editors, the store's own catch), a save
  that returns the verdict itself (the inbox `CannedResponseControls`,
  `variable-commit`, `VariableTableEditor`), and a context that reports
  through `reportFailed` and resolves (`SettingsMain`), which is judged by the
  report it made during the save and so must pass the error as the cause,
  `reportFailed(id, message, error)` - the report keeps whether it was a 507,
  and a call that omits the cause reads `failed` (#2685); a save an editor
  declines to send (`SaveBlockedError`) is `pending`, not a failure, and the prompt does not
  blame the engine for it. The request builder declines only the part it
  knows the engine refuses: an invalid elements list is held back while every
  other touched field is still sent (#3048). Send does the same: it leaves out
  the draft's disabled and incomplete elements (`sendElementsParts`, judged by
  the `elementNeeds` the editor's "Needs ..." chip uses) and sends the rest of
  the request, and the response's Elements section lists each incomplete one
  as "Not run - needs ..." (`leftOutElements`, #3066). An editor takes part
  by registering a save context; one that saves on its own is outside all of
  it, which is the defect #1450 was.
- **The builder's PUT is a merge-patch of changed fields** (`buildUpdatePayload`,
  #1436), never the whole record. The converse rule for a copy: spread the
  record, never a hand-written field list, because the list drops every field
  added after it was written (`useTreeCrud.ts`'s Duplicate omits the execution
  settings, #1519).
- **The console is not the log** (#1558): `electron/log.ts` on the main
  process (`appLogger()` / `mcpLogger()` from `electron/app-log.ts`), and
  `errors/error-logger.ts` in the renderer, forwarding through it whenever
  `window.electronAPI` exists. A field, never text, for anything a reader
  might filter on; one floor from the engine's `logLevel` for every log file
  in `<data-dir>/logs/`. `electron/**`'s ESLint config bans `console.*`
  outright (no `warn`/`error` allowance the way the renderer keeps) - a
  module kept Electron-free for its own tests (`power-save.ts`, `notify.ts`,
  `quit-shutdown.ts` and others under `electron/`) takes an injected `log`
  callback instead of importing `log.ts` directly, the same seam it already
  uses for `ipcMain` and the rest of Electron.
- Styling: Tailwind CSS v4; all colours via CSS custom properties.
- **Design system: `docs/design-system/`**: tokens, elevation, typography,
  component patterns, accessibility, one page per token family
  (`index.md` lists them). **Read the page before touching any UI file.**

## Tests default to the `node` environment

A DOM costs about 2s per file and half the suite never touches one. If your
test renders, or reaches `document` / `window` / `localStorage` (zustand
`persist` does, without naming it), start the file with:

```ts
/**
 * @vitest-environment jsdom
 */
```

Forgetting it fails loudly (`document is not defined`), never silently.

**A test's budget is a hang detector, sized for the slowest CI leg.**
`src/test/timeouts.ts` holds the suite's budgets (60s a case and hook, 15s
for `waitFor` / `findBy*`); `vitest.config.ts` and `src/test/setup.ts` read
them. A hand-sized budget is a measurement on one machine times a guess: a full
parallel run on four cores measures cases at 6x their idle figure, and Windows
runs the suite 3-4x slower again. A case names no budget of its own:
`timeouts.guard.test.ts` refuses a numeric `timeout:` in a test file, and a case
that runs a whole build uses `BUILD_TEST_TIMEOUT_MS`.

**A ceiling's docblock and a test file's size have guards beside that one.**
`ceiling-docblock.guard.test.ts` keeps a ceiling's docblock to the rule, with no
value and no raise history; `scripts/test-size-lint.py` caps a test file at
1,500 lines (root `CLAUDE.md`, "Testing").

**Render cost is held down by fixture size, not by the clock.** Ask what the
fixture size is _for_. A property such as "past the grid's first window" needs
a fixture one step past that window, not hundreds of rows. A case that loops
over a fixture table renders one case per `it.each` row and unmounts what it
rendered, never all of them inside one test. A case that waits out the app's
real retry backoff sets `retry: false` on the client it drives
(`scenario-run-service.test.ts`). A slow test is a cost every run pays even
when it passes.

**A source scan cannot see a class that arrives in a variable.** A guard that
greps for `<Badge className="bg-…">` misses a background bound from
`statusColor` or `config.tint`. For class-list defects, render the component
and assert on `element.className`, and derive the guard's rule from the
component (which variants actually carry a `hover:bg-*`) rather than
hardcoding it.

**A response reaches the pane through two funnels, and a field added to one is
missing from the other.** `responseFromExecuteResult` (live `/execute` body)
and `responseFromRunResult` (a stored trace, from History) both build
`ResponseState` and neither knows about the other. When you add a field to
one, add it to both and assert they agree (`validation-funnels.test.ts` is the
shape: drive both with the same input, compare). The engine stores the _same_
object it returned rather than letting each side derive its own.

**Before measuring or changing a class, `rg` for it in the components.** A
conclusion about a combination the app never renders is not a finding.

**Reveal inside the scroller you mean, never `scrollIntoView` in the shell**
(#1612). `Element.scrollIntoView` walks every scrollable ancestor until the
target is satisfied, and Chromium counts an `overflow: hidden` box as
scrollable for that purpose - it has no scrollbar and no user gesture can
move it, but a script can, and once it has there is no way back. Name the
container the reveal means with a data attribute (`data-setting-scroller`
is the settings pane's) and scroll it directly with `scrollWithin`
(`@/lib/scroll-within`), which computes the offset from
`getBoundingClientRect` and calls that one container's `scrollTo`.

## UI rules (enforced by tests - breaking one fails CI)

- **Status colours have three tokens:** `--status-*` (dot/icon/tint),
  `--status-*-text` (when the colour _is_ the text), `--status-*-fill` (solid
  chip under a white label). Using the bare fill as a foreground is the most
  common colour bug here. → `status-color-tokens.test.ts`
- **`--primary` vs `--primary-fill`:** `--primary` is text/ring/chart and
  brightens in dark; `--primary-fill` is the solid button background and is one
  value in both themes. Do not unify them: pinning `--primary` drops accent text
  from APCA Lc 44-69 to 22-25.
- **No raw Tailwind palette** (`text-green-500`) anywhere in `modules/` or
  `components/` → `palette-tokens.test.ts` (widened from the request/response
  tree by #1693). The two exemptions are `text-purple-500` marking a load test
  in `RunItem` and `RunKeyMetrics`: a kind, not a status, with no token that
  means it. Add one only with the measurement that justifies it, in the
  guard's own list.
- **No chart series on `--primary`, `--accent` or `--chart-1`**: they track the
  user's accent and collide with a semantic series. The status-code chart
  resolves through the `--status-*` family. → `status-code-series.test.ts`
- **No bare `rounded`**: it ignores the Roundedness setting.
  → `radius-token.test.tsx`. **No radius class at all** is the same escape hatch
  pointing the other way: it pins the box at 0 for a user who chose Rounded. No
  source scan can flag it, because plenty of surfaces are square on purpose
  (header bars, tab strips, full-bleed editors); only the component knows which
  it is, so render it and read `element.className`.
  → `boxed-surfaces.test.tsx`, `KeyValueRow.test.tsx`
- **A drawer row's hit area needs two things, not one.** A row that carries a `⋯`
  menu cannot be one button, so it is an `h-8 items-center` container that
  paints the hover fill plus a narrower activator button holding the handler.
  That leaks clicks twice over: `items-center` leaves the button content-height,
  and the row's own box (indent, flex gaps, right padding) belongs to no child.
  The fix is `self-stretch` on the activator **plus** the row delegating clicks
  that land on itself (`e.target === e.currentTarget`, which keeps the chevron
  and `⋯` out and stops a double-fire on bubble). → `drawer-row-hit-area.test.tsx`.
  Assert the height as a `className`, not `offsetHeight`: jsdom has no layout
  and reports 0 for everything.
- **Inside a tooltip, every colour is a tint of `--primary-foreground`.**
  `TooltipContent` paints `bg-primary-fill`, where the canvas-tuned
  `--muted-foreground` measures 1.04-2.27:1, a disappearance rather than a
  de-emphasis. Secondary lines use the `TooltipHint` primitive, which holds the
  one tint, and a tooltip block writes no `opacity-N` of its own.
  → `tooltip-hint-contrast.test.ts` (ratios per scheme, plus a scan of every
  tooltip block in `src`), `tooltip-icon-button.test.tsx` (the rendered
  class, which the scan cannot see)
- **A tooltip's value and the hint sourcing it stack; they never share a flex
  row.** `TooltipContent` is capped at `max-w-xs`, a `break-all` value has a
  min-content width of about one character, and a `shrink-0` hint keeps its
  intrinsic width, so one long source name leaves the value a vertical strip of
  letter fragments. Write `TooltipValue`, which holds the stacked shape. The
  variable popover's source line follows the same rule (#1320); the block scan
  below reads `TooltipContent` blocks only and a popover is not one, so that
  line is guarded by a rendered-class check in `variable-popover.test.tsx`.
  → `tooltip-value-layout.test.ts` (the same block scan, from
  `tooltip-blocks.testkit.ts`), plus rendered-class guards in `VariableInput/`
- **Adding an accent scheme:** `constants/color-schemes.ts` + `index.css`, both
  themes, nothing else. → `color-schemes.test.ts`
- **A `Badge` that paints its own `bg-` must be `variant="chip"`.** Every other
  variant pairs `bg-x` with `hover:bg-x/80`, and `cn()` (tailwind-merge)
  replaces `bg-*` but not `hover:bg-*`, so the caller's fill wins at rest and
  the variant's hover wins on hover. → `badge-hover.test.tsx`
- **The `docs/design-system/` pages' values are checked against `index.css`**,
  and the paths the Source Files table on `index.md` names are checked to exist
  → `design-system-doc.test.ts`. Prose is not: if you change a value, read the
  sentence around it, and if you rename a component the doc describes, the table
  row fails but the section around it will not.
- **Accessibility has a page of its own**, `docs/design-system/accessibility.md`
  (after `focus-states.md`): which check holds which
  rule, why a tooltip is not a name, why `outline-none` needs a replacement in
  the same class string, and the three `jsx-a11y` rules configured rather than
  obeyed as written. `eslint-plugin-jsx-a11y` recommended runs on every `.tsx`
  under `pnpm lint`, so a hand-rolled `role="button"` without a tab stop or a
  key handler fails CI at the line. The rules it cannot see are suppressed at
  the line, and that section enumerates every one of them: adding a suppression
  means adding it there, with its reason, and raising the ceiling (#1282).
  → `focus-indicator.test.ts`, `icon-button-labels.test.tsx`,
  `a11y-suppressions.test.ts`, plus the lint itself
- **UI text follows `docs/ux-writing.md`'s voice and case rules**: no "Failed
  to" / "Could not" / "Please" opener, no exclamation mark, sentence case on
  every label surface. The scan reads every string through
  `lib/ui-strings.testkit.ts` (logs, comments, tests and `electron/mcp/**` left
  out); a breach an open issue owns goes in its `KNOWN_BREACHES` with that
  number, and the fix deletes the entry. → `voice-casing.test.ts`. The same
  scan holds the spellings: `Settings ›` not `Settings >` (or any names joined
  with `>`), "cURL" not "curl command", `…` not three full stops after a word,
  and "collection" or "nested collection" not "folder" (a directory on disk is
  listed in the test by reason).
  → `user-text-spelling.test.ts`

## Borders: what a rule sits _on_, never what it is

**A border is invisible or not depending on what it sits _on_, never on what it
is.** `--border` is tuned for the canvas (1.14) and is the same colour as
`--card` in dark (1.00), so a rule inside a card is simply absent. A card's own
outline on `border-border` is correct, because that edge faces the canvas; both
read as `border border-border bg-card` in the source, so only the ancestry
tells them apart.

**Write `border-rule`, not a border token.** A surface class (`surface-card`,
`surface-sunken`) sets its background and declares the `--rule` that reads on
it; `border-rule` inherits the right value, per theme, including through
nesting. Card resolves to 1.304 light / 1.278 dark, sunken to 1.356 / 1.343,
parity a single token cannot give. On `--muted` / `--accent` no border token
works at all (`--border-strong` is weaker there than `--border` in dark, 1.11
vs 1.16, and the pair inverts in light), which is why sunken uses an alpha of
`--foreground`. Definitions in `index.css`, rationale in
`docs/design-system/surfaces.md`.

The mistake is **enumerable, not impossible**: a `border-rule` under no
declared surface silently falls back to the invisible default. So guard the
_declarations_ (`surface-rule.test.tsx`, `ImportModal.surface-rule.test.tsx`);
asserting `border-rule` is present proves nothing. The surface classes are in
use across the tree; a new surface declares one rather than picking a token.
`Card` declares its own (`bg-card surface-card`, `card.test.tsx`), so inside one
a divider is `border-rule` and nothing else.
On an element whose primitive already sets a background utility
(`DialogContent`'s `bg-background`), `surface-card` alone loses the cascade:
write the pair `bg-card surface-card` (see `docs/design-system/surfaces.md`).

## Driving the renderer without Electron

A sweep or a probe runs the renderer under vite and drives it with
playwright-core, no Electron: `pnpm exec vite --port <N> --strictPort`, the
engine on a port of its own, and `DEFAULT_ENGINE_PORT` in
`src/config/network.ts` patched in a worktree only (it is what the renderer
uses when no preload reports a port). Do not hand the page a stub
`window.electronAPI` carrying just `enginePort`: `errors/error-logger.ts` and
`TitleBar.tsx` read the object's presence as the whole bridge and would call
methods it lacks. Chromium is pre-installed at `/opt/pw-browsers/chromium` and
needs `--no-sandbox`. `window.electronAPI` is absent there, so every
preload-only path (file parts, the quit flush, system notifications, the OS
proxy) is off and its fallback is what you measure. Every root poll is a
TanStack `refetchInterval` with the background default, so a hidden window
measures the paused case; an idle figure needs the window visible and
untouched, and the health log's 30 s cadence is the proxy that proves it was.

**Plain Chromium needs the shell's bridge, or the engine refuses it.** It
sends `Origin: http://localhost:<port>` on every engine call and has no
`electron/engine-origin.ts`, so the gated engine answers `403` and the renderer
reads it as a CORS failure. Give the page the same bridge over a CDP session
(`context.newCDPSession(page)`): `Fetch.enable` on the engine URL at both the
`Request` and the `Response` stage; a paused request continues
(`Fetch.continueRequest`) without `Origin` and `Referer`; a paused response
continues (`Fetch.continueResponse`) with `Access-Control-Allow-Origin: *`
added and, on an `OPTIONS`, the preflight's `Access-Control-Request-Method` /
`-Headers` echoed as `Access-Control-Allow-Methods` / `-Headers`. The body
streams through untouched, so the renderer's `EventSource`s (run events, the
inbox live view) work. `context.route` cannot do this: `route.continue`
cannot add a response header, and `route.fetch` reads the whole body before
`route.fulfill` answers, so a stream never opens.

## Docs to keep in step

| Doc                                 | Update it when you change…                                                        |
| ----------------------------------- | --------------------------------------------------------------------------------- |
| `docs/design-system/`               | Any token value, colour rule, radius, or shared UI primitive                      |
| `docs/ux-writing.md`                | Voice, error-message templates, terminology, or any user-facing string convention |
| `docs/app/COMPONENTS/`              | Adding or moving a module / shared component                                      |
| `docs/app/architecture.md`          | Renderer-side structural decisions                                                |
| `docs/app/state-management/`        | Adding a store, changing query keys or cache policy                               |
| `docs/app/api-integration/`         | Request/response shapes the renderer sends                                        |
| `docs/app/variable-resolution.md`   | Resolution order, scopes, the resolver hook                                       |
| `docs/app/import-collections/`      | Detectors, drafts, any format mapping                                             |
| `docs/app/pm-api-compatibility.md`  | Which `pm.*` APIs the runtime supports                                            |
| `docs/app/data-driven-runs.md`      | Data files, bound rows, `{{data.*}}`                                              |
| `docs/app/graphql.md`               | The GraphQL body mode, schema explorer, GET transport                             |
| `docs/app/openapi.md`               | Spec binding, sync, diff, export from the app's side                              |
| `docs/app/file-name-conventions.md` | The naming conventions themselves                                                 |
| `docs/app/building.md`              | App build steps or tooling                                                        |
| `docs/engine/logging.md`            | The app's log record, categories, file names or the IPC path                      |

**A test that reads a file outside `app/` registers it in
`src/lib/routed-inputs.testkit.ts`**: a page under `docs/` in
`DOC_READING_GUARDS`, an engine source or fixture in `ENGINE_READING_GUARDS`, a
repository-root file in `ROOT_READING_GUARDS`. CI routes only the paths named
there (every area filter excludes Markdown, `app` matches nothing under
`engine/`, and `install.sh` belongs to the installer's filters alone), so a
guard whose input is unrouted never runs on the edit that breaks it and fails
later on an unrelated change. Those lists and the `app_doc_fixtures` /
`app_engine_inputs` / `app_root_inputs` filters in `pr-tests.yml` are compared
by `routed-inputs.test.ts`, which fails if either side changes alone. Take the
path from the registry rather than spelling it again in the guard.

Module READMEs carry the _why_ for their feature and are easy to miss:
`app/src/modules/README.md`, plus one each for `welcome/`, `request-builder/`
and `dashboard/`.
