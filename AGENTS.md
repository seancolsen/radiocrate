## Working on large tasks

Before starting anything bigger than a focused change, break it into steps that
each end in a state you can check (it compiles, a test passes, the UI shows
it), and work through them in order.

Use sub-agents to keep your own context for the decisions and the integration:

- **Delegate the reading.** A sweep across many files, a "where is X handled"
  question, or a look through a spec and its code: hand it to an agent and keep
  its conclusion, not the file dumps.
- **Delegate self-contained pieces.** A step with a clear goal and its own files
  (a migration and its test, one component and its story, triaging a failing
  suite) can go to an agent while you hold the overall plan.
- **Brief it like a new teammate.** An agent knows only its prompt: give it the
  goal, the files and specs to read, the rules from this file that apply, what
  you've ruled out, and what you want back.
- **Check what comes back.** An agent's mistakes read as confidently as its
  findings. Read the diff it made, and rerun the checks yourself before you
  build on it.
- **Run independent work in parallel, but not builds.** Agents that only read,
  or edit files no other agent touches, can run at once. Two cargo commands at
  once can exhaust the host's memory, so anything that builds (cargo, the
  Playwright suites) runs one at a time.
- **Don't delegate the small stuff.** A lookup whose answer is one or two tool
  calls away is quicker done yourself.

## Validation

Run cargo yourself, fixing any errors you notice:

1. `cargo check`
2. `cargo clippy`
3. `cargo fmt`

Scope `cargo test` to the crates you changed (`cargo test -p backend`), one
`-p` per invocation: a `--workspace` run, or several `-p` in one, has been
known to recompile `libduckdb-sys` from scratch, which takes 20+ minutes.

### Finish with a release build

At the very end of your work, once everything else passes, run
`cargo xtask build-release` (the frontend, then `radiocrate` in the release
profile). It checks that the release build still works, and it warms the build
cache for the QA I'll do afterwards, so run it after your last edit to code.
Skip it only when the change touches no code (docs or specs alone).

### Vendoring Querydown

Run `cargo xtask vendor-querydown` whenever you bump `QUERYDOWN_REV` in
`xtask/src/main.rs`, then verify against the result. It runs `wasm-pack build`
in Querydown's own checkout under `target/querydown-src/`.

### Building the E2E server binary

`cargo xtask e2e-build` builds `radiocrate` alone in the dev profile, reusing
the `libduckdb-sys` that `cargo test -p backend` already compiled, so it costs
our own crates plus a link. Run it after a backend change, before
`bun run test:e2e`; the suite refuses to run against a binary older than the
backend sources.

### The production frontend (`frontend/`)

The production frontend in `frontend/` is a **React SPA with no `Cargo.toml`**,
built with [Bun](https://bun.sh)/Vite. Run its checks from `frontend/`:

- `bun run typecheck` (tsgo `--noEmit`)
- `bun run lint` (ESLint + `eslint-plugin-react-hooks`, React Compiler rules included)
- `bun run format:check` (Prettier)
- `bun run test:unit` (Vitest)
- `bun run build` (Vite → `frontend/dist`)
- `bun run test:visual` (Playwright component screenshots, light + dark)
- `bun run test:e2e` (Playwright against the real server; needs a current
  `cargo xtask e2e-build`, see above). `bun run test:e2e -- record.spec.ts`
  runs one file

### Writing visual snapshot tests

Snapshots render **one component at a time**, through the component harness at
`frontend/src/dev/harness/`. To add one:

1. Add a story to `src/dev/harness/stories.tsx` — the component, the props
   or store state it's about, and the size of the stage it sits on. The harness
   serves it at `/harness.html?story=<id>` over a stubbed backend
   (`src/dev/harness/mockApi.ts`), so a story needs no route mocking.
2. Add a test to the matching spec (`shell` / `query` / `record`) that calls
   `openStory(page, id, colorScheme)` and shoots the returned stage — or the
   dialog/menu, for a component that renders through a portal.

Baselines live under `tests/visual/__screenshots__/<light|dark>/<story>.png`, so
the story id *is* the snapshot path. Keep it hierarchical
(`filter-builder/preset-expanded`).

Avoid whole-app snapshots: `app.spec.ts` holds the only two, and they're about
the frame itself. An overabundance of full-viewport snapshots creates undue
churn. If a story can only reach its state by chaining interactions against a
stand-in backend, that's a sign it wants an end-to-end test against a real one
instead — don't force it into a snapshot.

Behavioral (non-screenshot) Playwright specs still drive the assembled app
through the URL-param seam in `src/dev/seed.ts` (`?expose=1` puts a store
facade on `window.__appStore`).

### Writing E2E tests

`frontend/tests/e2e/` drives the production build, served by a debug
`radiocrate` binary, on a fresh copy of a pinned sample library: one server per
test. The design is `specs/2026-11-e2e-tests/spec.md`. Write one only when
**the backend's answer is the thing under test**:

| The question | Where it's tested |
| --- | --- |
| Does this component look right in this state? | Harness story + snapshot |
| Do these components behave together, given canned data? | `tests/visual` behavioral spec over the seed seam |
| Does a pure function or a store action do the right thing? | Vitest |
| Does the server do the right thing for this request? | `cargo test -p backend` |
| Does the user get the right result from the real system? | **E2E** |

Keep the suite small: tens of journeys, not hundreds of cases.

- **Import `test`, `expect` and `look` from `./fixtures`.** Every test gets
  `app` (the page object, `support/app.ts`, loaded and ready), `api.rpc` and
  `db.query`. The library is the realistic sample (63 tracks, every one rated
  and played); `test.use({ library: "empty" })` gives a new, empty one, and
  `test.use({ privateCollection: true })` gives the test its own copy of the
  audio files (`server.collection`) to change before a rescan. Never change
  the shared `target/e2e/collection`.
- **Time is frozen** at `E2E_NOW` (2026-01-15 12:00 UTC) in the fixture, the
  browser's `Date` and the server's `now()`. Measure durations with
  `performance.now()`, never by subtracting `Date.now()`s. Two plays of one
  track need `page.clock.setFixedTime` stepped between them.
- **Assert behavior first**, with web-first `expect`s on roles and names. For
  "this region shows the right data", use text snapshots:
  `toMatchAriaSnapshot()` for DOM, `expect(await app.grid.text()).toMatchSnapshot("x.txt")`
  for the canvas grid (read through `gridText` on the `?expose=1` facade).
  Assert persistence by `app.reload()` and reading the UI again; `db.query`
  only for what the UI can't show.
- **Pixel snapshots are a budget:** about one per spec file, light only, of a
  region rather than the page. `globalSetup` fails the run past
  `PIXEL_BUDGET` (12). Needing a 13th means replacing one or raising the
  constant in the same change.
- **Look without asserting:** put `await look(page, "step")` at each step, then
  run `E2E_LOOK=1 bun run test:e2e -- <file> -g "<title>"` and read the PNGs in
  `test-results/look/<test>/`. A failure keeps a screenshot, a trace and the
  server's log.
- **Arrange through the API, act through the UI.** A precondition (a saved
  query, a playlist, an unrated track) is an `api.rpc` call; each creation
  flow is tested through the UI once, in its own spec.
- **No `waitForTimeout`.** Wait for what the user would see, `expect.poll`
  the facade, or wait for the `/api/rpc` response (autosave idles 5 s first).
- **Never hard-code an id;** find records by what the user sees.
- **Guards fail a test** on a page error, a `console.error`, an `/api/` 5xx
  or a server panic. A test that expects one opts out with
  `test.use({ allowedErrors: [/…/] })`.
- `bun run test:e2e:update -- <file>` rewrites that file's baselines; scope it
  to the file you changed.

### Keeping the kitchen sink current

`/kitchen-sink.html` (`frontend/src/dev/kitchenSink/`) is a dev-only page
showing every piece of UI that carries color, light and dark side by side. I
use it to tune the palette. When you change the app's colors, keep it complete:

- **New UI that carries color** (an accent, danger, preset, field or other
  non-gray token, or a new color state of an existing component): add it to
  `KitchenSink.tsx`, or to the mockup page (`src/dev/mockup/Mockup.tsx`, a
  miniature of the whole app at `/mockup.html`) if it only appears with store
  state. The kitchen sink has a visual snapshot (`tests/visual/kitchenSink.spec.ts`),
  so run `bun run test:visual` after changing it and update the baselines; the
  mockup deliberately has none.
- **New color token in `app.css`:** add its name to `TOKENS` in
  `KitchenSink.tsx`.
- **Changed class strings for the text buttons, text input or select:** the
  kitchen sink keeps its own copies of these, so update them there too.

Plain grayscale UI doesn't belong there. See `frontend/src/dev/README.md`
for how the page works.

### Fixing unrelated problems

If your validation steps uncover any problems that predate your work, fix them in
a separate commit.

## The scanner reads tags once

A file's tags are read when the scanner first meets it, to make its track,
album and artists. After that the library is the record, and **a re-scan never
reads a known file's tags again**. This is intentional, not a bug: don't "fix"
it. A file whose size or mtime changed (retagged, say) is *modified*, and only
its `file` row's hash, size, duration and mtime are updated (`BATCH_SQL` in
`backend/src/scanner/staging.rs`); a moved file keeps its records too. So a
title, album or artist changed in a tagger doesn't reach the library, and
nothing the user has edited in the app is overwritten from the file. The E2E
test "a retagged file keeps the library's title after a re-scan"
(`frontend/tests/e2e/rescan.spec.ts`) holds it in place. How files are matched
to records is in `backend/src/scanner/mod.rs`.

## Timestamps are UTC

Every timestamp in the database is **UTC civil time**: a plain `TIMESTAMP` (or
`TIMESTAMP_S`) column, zone-less, meaning UTC by convention. Only the frontend
converts, to and from the viewer's local time. The full reasoning, the
limitations and the alternative we rejected are in
`specs/2026-11-utc-timestamps/decision.md`. Read it before touching anything
time-related. In short:

- **Why:** the bundled DuckDB has no ICU, the extension that knows time zones,
  so `now()`, `CAST(NOW() AS TIMESTAMP)`, `DEFAULT now()` and the scanner's
  stamps are all UTC. The browser used to store its *local* time, so in UTC-5,
  `timestamp:<1h` missed the last hour's plays (it took `<6h`), and newly
  scanned tracks showed as added in the future.
- **The backend keeps it that way** (`db::config` in `backend/src/db.rs`):
  each library has its own extension directory (`<db-dir>/extensions`) and
  autoloading is off. DuckDB would otherwise load ICU lazily from the shared
  cache, even with autoloading off, and switch to the server's zone
  mid-session. A query that needs ICU now fails instead. Don't undo either.
- **New columns are `TIMESTAMP`, not `TIMESTAMPTZ`.** Without ICU,
  `TIMESTAMPTZ` has no `+ INTERVAL`, no subtraction, and its zone functions
  fail.
- **The browser writes "now" as UTC** (`nowUtcText()`, `YYYY-MM-DD
  HH:MM:SS`), never local time. A value the user types in local time is
  converted to UTC before it's written. Every conversion lives in
  `frontend/src/query/timestamps.ts`; use it rather than formatting with
  `getHours()` or `getUTCHours()` by hand.
- **Display converts; data doesn't.** Relative and absolute display, and the
  record editor's timestamp fields, show local time. Keys, lineage filters,
  DML `where` clauses and raw export keep the stored UTC text, which has to
  round-trip through DuckDB unchanged. A `DATE` is a calendar date and isn't
  shifted.
- **Calendar logic in SQL is in UTC days** (`date_trunc('day', …)`, a date
  typed into a filter). That's the accepted cost; rolling windows (`<1h`,
  `<7d`) are exact. The decision's §6 says how to add local calendar logic if
  it's ever needed.
- **Values written before 2026-11-24 weren't migrated:** old browser-written
  plays are local time read as UTC, off by the user's offset.
- **Test time features across zones:** `inZone("America/New_York")`
  (`src/dev/inZone.ts`) in Vitest, `test.use({ timezoneId, serverTimeZone })`
  in E2E (`timezone.spec.ts`), and `TZ=America/New_York cargo test -p
  backend db::` for the backend.

## Database table names in the UI

User-facing singular/plural names for tables live in `ENTITY_NAMES`
(`frontend/src/query/entityNames.ts`). When a migration adds, renames or drops a
table, update that mapping in the same change. Use `entityNames` / `nounFor` /
`pluralOrRaw` rather than building plurals by hand, and handle a table that
isn't in the mapping (user-created tables are expected).

## Locked tables and columns

The user can change the database's structure from the Data structure page and
the record editor (the `ddl` RPC method, `backend/src/ddl.rs`): make, rename
and drop tables, add, edit and drop columns, add and drop constraints. What
keeps the app's own schema out of reach is one list in source,
`LOCKED_TABLES` (`api-schema/src/locked.rs`). An entity on it is **locked**:
no DDL from the app. Anything that isn't on it is the user's, however it got
there, including a table or column made from a DuckDB client.

- **A migration that adds, renames or drops a table or a column updates
  `LOCKED_TABLES` in the same change**, then `cargo xtask gen-api` (the
  frontend reads the list from `api-client/src/locked.ts`). The backend test
  `the_locked_list_is_what_the_migrations_create` fails until the list matches
  a freshly migrated database exactly.
- **A locked table doesn't lock its columns.** Each locked column is listed.
  A column the user adds to `track` is theirs to rename and drop.
- **Constraints aren't listed.** One is locked when it covers a locked column,
  and so is a locked table's primary key (`is_constraint_locked`).
- **The app's writes have to survive the user's columns.** Every `INSERT` into
  one of the app's tables names its columns, and nothing reads one with
  `SELECT *` by position. Keep it that way. `ddl` holds up its end by
  refusing a required column with no default on a locked table.
- **A migration can't rebuild one of the app's tables any more** (the
  `CREATE TABLE … AS` → drop → create → insert pattern of 0007, 0012, 0017):
  that would silently drop the columns the user added to it. Use `ALTER`, and
  if a rebuild can't be avoided, carry every column that isn't in
  `LOCKED_TABLES` across, which plain SQL can't do, so it needs code.
- **The server enforces it; the frontend only draws it.** `query/locks.ts`
  grays out what would be refused and puts the yellow lock (`LockMark`) on the
  Data structure page. Don't rely on the frontend check.
- **DuckDB can't alter everything.** It drops no constraint, drops no column
  under a unique constraint or before a keyed one, and alters no table with a
  `CREATE INDEX` on it. `ddl.rs` rebuilds the table or sets the index aside for
  those. Its module docs say which, and a new operation needs the same care.
- **A rename or drop carries the app's records with it** in the same
  transaction: `metadata.relationship`, `metadata.field`, `metadata."table"`,
  computed columns, custom comparisons, contextual queries and a preset's
  `base_table`. A new table that names tables or columns needs adding there.
- **Saved Querydown follows a rename or delete** (spec
  `specs/2026-12-structure-change-codemods/spec.md`). Before a table, column,
  computed column or custom comparison is renamed or removed, the frontend
  runs Querydown's codemods over every stored piece of Querydown
  (`query/structureChange/`), shows the user what's updated and what breaks,
  and sends the rewrites in the same `ddl` request (`DdlRewrite`, applied
  before the operations). A new place that stores Querydown, or a new record
  that names a table or column inside JSON, has to become a dependent there
  (`world.ts`), or a rename will leave it behind.

## Writing React

The `frontend/` app is **React 19** under `StrictMode`, with the React Compiler
enabled for `src/`. State lives in **vanilla Zustand stores with Immer**
(`src/stores/`), built once outside React by `createStores()` and handed down
by `<StoresProvider>`. The design is in
`specs/2026-09-react-migration/plan.md` ("State management"); these are its
rules.

### Stores

- **Actions are stable and live outside state.** Never put functions in state
  and never select them. Get them from `useAppActions()` (and
  `useCommandActions` / `useFormsActions` / `useUpdateActions`).
- **A selector returns a primitive, a reference already in state, or a shared
  constant** (`EMPTY_SELECTION`, …). A selector that builds a new array or object
  must be wrapped in `useShallow`, or computed in the component with `useMemo`
  over narrower selections — otherwise it re-renders on every store write.
  Selectors are pure functions in `selectors.ts`; call them inside
  `useApp((s) => selectX(s, …))`.
- **Never subscribe to whole state** (`useApp((s) => s)`). When a list's rows
  each need their own reads, give the row its own component so one row's change
  doesn't re-render the list.
- **Actions read `get()` after every `await`,** never a value captured before it.
  Keep the existing run/load tokens.
- **Gesture actions run synchronously in the event handler.** Never route "play"
  through "set state → effect": iOS ties audio permission to the gesture's call
  stack.
- **`stores/` never imports React** except `stores/react.tsx` (lint-enforced),
  and the framework-free modules (`query/`, `commands/`, `api/`, `audio/`,
  `editor/`, `grid/`, `log/`, `record/`, `state/`) import neither React nor a store.
- **Environment access is injected** through `AppEnv` (`stores/env.ts`) so store
  tests run in plain vitest with fakes.
- Immer makes every write a new reference along its path, so "replace, don't
  merge" is the default. `QueryResult` is a class instance and passes through
  undrafted; selection `Set`s are replaced wholesale, never mutated. Use
  `castDraft` when assigning a `readonly` array into a draft.
- Cross-store rules ("when a tab closes, drop its forms") are subscriptions in
  `createStores()`, not effects in components.

### Components and effects

- **Effects are for synchronizing with something outside React** (a canvas, a
  DOM listener, an observer, focus). State → state consistency belongs in an
  action or a `createStores()` subscription.
- **Imperative objects are fed by `store.subscribe`, not by renders.**
  `QueryResults` is the model: one layout effect creates the `CanvasGrid`, and a
  tab-keyed effect subscribes it to state with `fireImmediately`.
- **StrictMode double-invokes** renders, initializers and effects in dev. No
  fetch, timer or subscription starts in render or a `useState` initializer;
  every `addEventListener` / `subscribe` returns its cleanup; registrations use
  sets or per-entry counts, never a bare `++`/`--`.
- **Use `useLayoutEffect` when focus or measurement must happen before paint**
  (an input focusing on mount, a width read for first layout).
- **"Read once for this instance's life"** is a `useState(() => …)` initializer,
  with the parent supplying a `key` so a new subject gets a new instance. A
  conditionally shown dialog with mount-time behavior (autofocus, a one-time
  seed) needs its own body component, not an early return.
- **Lists use `.map` with a stable `key`** (an id, never the index when rows can
  move).
- **Lint idioms** (`react-hooks` recommended, React Compiler rules):
  - Don't write `ref.current = x` in render. Sync a "latest value" ref from its
    own `useEffect`.
  - Don't `setState` synchronously in an effect body. Seed the state instead, or
    set it from a later callback.
  - A component that hands its DOM node to a caller uses `forwardRef`, not a
    custom ref-shaped prop.
- **`className`, not `class`.** Conditional classes go through `cx()`
  (`components/ui/cx.ts`). Styling is Tailwind utilities (Prettier sorts them).
  A custom "extend my classes" prop is also named `className`.
- **Icons are components:** `<Icons.Edit className="…" />` from `src/icons.tsx`.
- **Portals** are `createPortal(…, document.body)`. React focus events bubble
  through portals, so a form that must ignore focus moving into its own portaled
  menu listens with a native `focusout` listener.

### Icon-only buttons get tooltips

Every button that shows an icon and no text wears a tooltip naming it. Write
the name **once**; it becomes both the tooltip and the `aria-label`.

- **Use `IconButton`** (`components/ui/IconButton.tsx`) wherever its look fits.
  Its `label` is the tooltip and the accessible name, so it needs nothing more.
- **A button `IconButton` can't style** (the tab bar's toggles, the play button,
  a close ×) spreads `useTooltip({ label })` from `components/ui/Tooltip.tsx`:
  `{...triggerProps}` onto the `<button>`, and `{tooltip}` rendered beside it.
  Don't also write `aria-label` or `title` by hand. If the button has its own
  handler for one of the tooltip's events (`onPointerDown`, …), call the
  tooltip's from it.
- **The label is a name, not help text:** "Save", "Close explorer",
  "Playback actions". A few words, sentence case, no trailing period.
- **Give it the `command`** whose keyboard shortcut does the same thing (`Save`
  → `tabs.save_active`). The chord as the user has bound it shows in the
  tooltip and goes out as `aria-keyshortcuts`. Only when the button and the
  command really do the same thing: a tab's close × names `tabs.close_active`
  only on the active tab.
- **A button whose text label sometimes hides** (a `SplitButton` on a narrow
  toolbar) passes `null` to `useTooltip` while the label shows. Then it has no
  tooltip and no `aria-label`, since the visible text already names it.
- **Disclosure chevrons** (`ExpansionToggle`, a tree row's ▸) are the exception
  and get no tooltip.
- **Draw a keyboard shortcut with `<Kbd chord={…} />`** (`components/ui/Kbd.tsx`),
  never as plain `formatChord` text.

## UX standards

### Menus show keyboard shortcuts

Every menu row that does what a command (`commands/registry.ts`) does shows the
shortcut the user has bound to it, right-aligned. Pass the command's id as
`command` to `MenuItem` / `MenuToggleItem` (`components/ui/Menu.tsx`); the chord
and `aria-keyshortcuts` follow from the user's current binding, and an unbound
command shows nothing. To keep this true over time:

- **When you add or change a menu row,** check `ALL_COMMANDS` for a command that
  does the same thing and name it. Don't hand-write a chord into a label.
- **When you add a command,** look for the menu rows (and icon buttons, via
  `IconButton`'s `command`) that already do it, and name the command there.
- Name the command only when the row and the command really do the same thing.
  A row raised for an item other than the one the command acts on (the tab bar's
  context menu on a tab that isn't active, say) names none, as a tab's close ×
  names `tabs.close_active` only on the active tab.


### Record actions

What can be done to records ("Play", "Queue", "Show albums", "Edit",
"Delete", …) is one list, `CUSTOM_ACTIONS` and `COMMON_ACTIONS` in
`frontend/src/record/actions.ts`, in the order the UI lists them. Every place
records are offered actions (a result row's menu and its submenus, the
multi-select toolbar, the record editor's actions menu, an embedded record's
menu, the global search) renders them through `listActions` and
`RecordActionItems`: custom actions, a separator, then common ones.

- **A new action is one entry there,** with its name, icon, whether it's
  destructive, acts on several records, opens a dialog, shows in the global
  search, and which places offer it. Don't add an action's menu row by hand.
- An action that needs a dialog opens it through a store action (`requestRate`,
  `requestAddTracksToPlaylist`), and its label ends in "…" by itself.
- A menu names each action's table ("Edit album") only when its actions span
  more than one table.

### Drag to rearrange

Anything the user rearranges by dragging works the same way, so a gesture learned
in one list works in the next. Build it on `usePressDrag`
(`frontend/src/gestures/usePressDrag.ts`), which implements everything here except
what's drawn. `useFieldDrag` (the record editor's fields) is the small example;
`useTreeDrag` (the explorer) adds nesting.

- **The item doesn't move while it's dragged.** It stays in its place, grayed out
  (`opacity-50`), and nothing else in the list shifts. The list only changes on
  drop.
- **A chip follows the pointer** (`DragChip`, placed with `dragChipTransform`),
  naming what's in hand: an icon and a few words.
- **A blue line marks where it would land** (`bg-accent h-0.5`), in the gap between
  two items. No line when the drop would change nothing. A drop *into* something
  (a folder, a playlist) outlines the target instead.
- **Mouse or pen:** a press past `DRAG_THRESHOLD` picks the item up. Below that it's
  an ordinary click, and double click and right-click keep their usual meanings.
- **Touch:** a vertical swipe scrolls the list, as it would anywhere. Touch-and-hold
  (`LONG_PRESS_MS`) picks the item up. Touch-and-hold-and-release without moving it
  raises its context menu, which is the touch equivalent of a right-click, so
  anything draggable keeps a way to reach its menu.
- **While dragging,** the list scrolls near its edges, Escape cancels, and the click
  the release produces is swallowed.

What the caller has to do: mark the draggable element `select-none
[-webkit-touch-callout:none]`; have its `onContextMenu` call `preventDefault()` and
open nothing while `pressing()` is true, since the hook raises the menu on release
through `onHold`; and return `target: null` from `locate` for a drop that goes
nowhere. Test the touch paths through CDP's `Input.dispatchTouchEvent`, as
`tests/visual/explorer.spec.ts` and `record.spec.ts` do.

Not everything is there yet: the explorer tree draws no chip, and the tab bar has
its own horizontal hook (`useTabDragReorder`).

## Git commits

Whenever you change files in the repo, make a Git commit at the end of your turn, without being asked. Commit straight to the current branch (usually `main`), and don't push.

Write your final response first, then use it in the commit message, formatted like this:

```
<Short imperative summary>

<My prompt, verbatim>

---

<Your final response to me, in markdown, verbatim>
```

- Copy my prompt exactly, including its paragraph breaks. Don't summarize or reword it.
- The response in the commit should be the same text you show me at the end of the turn.
- Pass the message with `git commit -F <file>` (write the file to your scratchpad), so markdown, backticks and quotes survive the shell.
- If your work includes refactoring or unrelated bug fixes, try to separate that work out into separate commits that can stand on their own. Only do this if it's easy though.

## Your summaries

When writing your final message at the end of your work:

Don't:

- Don't summarize the aspects of your work that would align with my prompt. Any information that I already expect is superfluous.
- Don't summarize manual QA work that is left to do, unless it requires specific or unconventional steps that you think I might not intuitively discover.
- If you're only part-way through the implementation of a multi-step spec that is already documented, then you don't need to mention the remainder of the work.
- Don't summarize your validation checks.
- Don't tell me about _how_ you implemented your work.

Do:

- Tell me about things I might _not_ expect.
- If you ended up addressing other issues along the way, mention them in an "Extras" section.
- If you improvised decisions on your own, summarize them succinctly within an "Improvised decisions" section.
- Call attention to any ways in which your work deviated from my prompt in a "Deviations" section.
- If you uncovered problems that you did not address (and do not see any further means of tracking), then call attention to them in an "Uncovered issues" section.
