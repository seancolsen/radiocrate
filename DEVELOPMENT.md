# Development & testing

This project ships a Docker setup so you can do development and testing inside a container. The main reason is to run **Claude Code with full permissions** (`claude --dangerously-skip-permissions`) safely.

## How it's wired up

- The project directory is bind-mounted at `/workspace` inside the container, so edits on the host (or by the agent in the container) are immediately visible on both sides.
- Build artifacts are kept in a named volume mounted at `/workspace/target`, so the container's builds **don't clobber your host `./target`** and persist across container runs.
- The cargo registry and git caches are persisted in named volumes, so crates aren't re-downloaded every time.
- The host `~/.claude` and `~/.claude.json` are mounted into the container, so the container reuses your existing Claude Code login.
- Port 3000 in the container, where `radiocrate serve` listens, is published on your host's loopback interface, at a host port you choose (see [Using the app from your host](#using-the-app-from-your-host)).

## First-time setup

Build the image (takes a few minutes — it compiles `wasm-pack` tooling and installs Node/Claude Code):

```sh
docker compose build
```

If your host UID/GID aren't 1000:1000, pass them explicitly:

```sh
docker compose build --build-arg USER_UID=$(id -u) --build-arg USER_GID=$(id -g)
```

Or set them once in a `.env` file at the repo root, which Docker Compose reads
and git ignores:

```sh
USER_UID=1001
USER_GID=1001
```

## Daily use

Open an interactive shell in the container:

```sh
docker compose run --rm --service-ports dev
```

`--rm` removes the container when you exit; the named volumes (build cache, crate cache) survive, so the next run is fast. `--service-ports` publishes the app's port to your host (see [Using the app from your host](#using-the-app-from-your-host)); `docker compose run` leaves it unpublished without it.

Only one container can hold the published port, so open further shells in the running container with `./dc` (`./dc` alone for a shell, `./dc <command>` to run one), not with a second `docker compose run`.

Inside the container you're at `/workspace` with the full toolchain so you can run cargo commands.

### Running Claude Code with full permissions

From inside the container shell:

```sh
claude --dangerously-skip-permissions
```

Because the container is isolated and only your project (plus caches) is mounted, you can let the agent run commands without approving each one.

To jump straight into Claude Code without a separate shell step:

```sh
docker compose run --rm --service-ports dev claude --dangerously-skip-permissions
```

## Using the app from your host

To run the server in the container and use the app in a browser on your host:

```sh
# Inside the container
./dist/radiocrate serve sample-data/realistic/collection
```

then open `http://localhost:3000` on the host. The container's port 3000 is
published at `127.0.0.1:${RADIOCRATE_PORT:-3000}` (`docker-compose.yml`), so
any editor, or none, gets the same setup.

- **Choosing the host port.** If 3000 is taken on your machine, pick another in
  a `.env` file at the repo root (gitignored, so it's yours alone):

  ```sh
  RADIOCRATE_PORT=3417
  ```

  or export `RADIOCRATE_PORT` in your shell, which takes precedence over
  `.env`. Then open `http://localhost:3417`. The server inside the container
  still listens on 3000, so the `serve` command doesn't change.
- **A new port takes a new container.** Docker publishes ports when it creates
  the container: exit and `docker compose run` again, or in VS Code run
  **"Dev Containers: Rebuild Container"**.
- **Use `localhost`, not the container's IP address.** On a Linux host
  `http://<container IP>:3000` would load, but it isn't a secure context, so
  `crypto.randomUUID`, the clipboard and the service worker are all missing and
  the app breaks in places. `localhost` counts as secure.
- **Only your machine can reach it.** The port is bound to `127.0.0.1` on the
  host, because Docker's published ports bypass host firewalls like `ufw`, and
  the server has no authentication.
- **The release binary embeds the frontend** (`frontend/dist`) when it's
  compiled, so run `bun run build` in `frontend/` before the release build for
  UI changes to show up.
- **Use one port per server on your host.** A browser keeps a service worker
  and storage per origin, so if you also run `radiocrate` natively on your host,
  give the two different ports.

## Visual snapshot tests (production frontend — React)

The production frontend in [`frontend/`](../frontend) is a React SPA. Its
whole-app visual snapshots are [Playwright](https://playwright.dev) full-page
screenshots, captured in **both light and dark** and committed under
`frontend/tests/visual/__screenshots__/` as the regression baselines. Playwright
writes a transient `*-actual.png` on a mismatch (gitignored); only the committed
baselines are tracked.

The frontend is pure JS (no `Cargo.toml`), driven by [Bun](https://bun.sh). From
`frontend/`:

```sh
bun install                # first time / after dependency changes
bun run typecheck          # tsgo --noEmit
bun run lint               # ESLint + eslint-plugin-react-hooks
bun run format:check       # Prettier
bun run build              # Vite → frontend/dist (+ Workbox sw.js, manifest)
bun run test:visual        # Playwright — compare against committed baselines
bun run test:visual:update # regenerate + commit the baselines
```

Both `test:visual` scripts first run `playwright install chromium`, which fetches
the browser build matching the pinned `@playwright/test` (and is a sub-second
no-op once it's present). On a host you also need its OS libraries, once, via
`bunx playwright install-deps chromium`; the container image already has them. In
the container, browsers live in the `playwright-browsers` named volume
(`PLAYWRIGHT_BROWSERS_PATH=/usr/local/ms-playwright`), so they survive an image
rebuild. If you invoke `bunx playwright test` directly instead of going through
the scripts, run the install yourself first. Screenshots
are only reproducible in the same (container) environment CI uses — font/GPU
drift on another machine produces spurious diffs.

## End-to-end tests (production frontend + real server)

`frontend/tests/e2e/` runs the production frontend build against the real
`radiocrate` server and a real DuckDB file, one server per test on its own copy
of a template database. The design and its reasoning are in
[`specs/2026-11-e2e-tests/spec.md`](specs/2026-11-e2e-tests/spec.md).

```sh
cargo xtask e2e-build      # the debug radiocrate binary the suite serves with
cd frontend
bun run test:e2e           # the whole suite
bun run test:e2e -- record.spec.ts            # one file
E2E_LOOK=1 bun run test:e2e -- -g "retitle"   # save a PNG at each look() step
bun run test:e2e:update -- record.spec.ts     # rewrite that file's baselines
```

What a run does before the first test (`tests/e2e/support/globalSetup.ts`):

- **Refuses a stale binary.** If anything under the backend's sources is newer
  than `target/debug/radiocrate`, it stops and says to run
  `cargo xtask e2e-build`. It never runs cargo itself. The build reuses the
  dev-profile DuckDB that `cargo test -p backend` compiles, so after a backend
  change it costs our crates plus a link (about 45 s).
- **Rebuilds `frontend/dist`** when the frontend's sources are newer than it.
  The debug binary reads `dist/` from disk, so no recompile is needed.
- **Rebuilds the template database** in `target/e2e/template/` when
  `collection.yaml`, the generator, the migrations or the scanner change (a
  hash of them is kept in `target/e2e/template.key`). It's the realistic
  sample library, generated as if it were 2026-01-15 12:00 UTC, with the
  server's clock pinned there too (`--fixed-now`, a hidden flag), so relative
  times and time-relative filters read the same on every run.
- **Holds the pixel budget:** at most 12 screenshot baselines in the suite.

A failed test keeps its database under `target/e2e/run/`, plus a screenshot, a
trace and the server's log under `frontend/test-results/e2e/`.

## Kitchen sink: tuning the colors (production frontend)

The **kitchen sink** is a dev-only page that puts every piece of UI that carries
color on one screen, with the light and dark themes side by side. Use it to tune
the palette. The industry also calls this kind of page a _living style guide_ or
_UI inventory_. Plain grayscale chrome is deliberately left out.

### Running it

You only need Vite. The backend doesn't need to be running, and nothing calls
the API. From `frontend/`:

```sh
bun run kitchen-sink   # vite, opening /kitchen-sink.html in your browser
```

If you're already running `bun run dev`, go to
`http://localhost:5173/kitchen-sink.html` on that server instead (or whatever
port Vite reports).

| URL                              | Shows                                           |
| -------------------------------- | ----------------------------------------------- |
| `/kitchen-sink.html`             | Light and dark side by side, scrolling together |
| `/kitchen-sink.html?theme=light` | Light only, full width                          |
| `/kitchen-sink.html?theme=dark`  | Dark only, full width                           |

### What's on it

- **Tokens:** a swatch for each color token in
  [`app.css`](frontend/src/app.css) other than the grays, with its current value.
- **Field labels:** one record-editor label per field kind (text, number, uuid,
  timestamp, boolean, other, link, records), each plain and focused, plus the
  "modified" star.
- **Buttons:** text buttons (primary, disabled, danger, bordered, plain), icon
  buttons, and the builder's split buttons (on, off, with a problem).
- **Inputs:** checkboxes, text inputs, a select, the record editor's editing
  box, and Querydown editors with and without a problem, plus a highlighted
  display section.
- **Menus:** plain, disabled and danger rows, and checkbox and radio rows.
- **Presets, embedded records, and the drag chip.**
- **Timeline manager:** its waveform canvas, with the selected track, another
  track and audio that no track covers.
- **Banners and messages:** the update and error bars, the record editor's
  failed-save strip, a query diagnostic, and accent and danger text.

The colors that only appear in context live on the separate [mockup](#mockup-the-app-in-miniature)
page.

The whole page is covered by a visual snapshot per theme
(`tests/visual/kitchenSink.spec.ts`), so a palette change anywhere on it shows
up as a screenshot diff.

### Hot reloading

Edit a color in `app.css` and both themes update in place, without a reload,
keeping whatever you've clicked or typed. The swatches' values and the
canvas-painted grid refresh too. Edits to components hot-reload the same way.

### How it works

- [`frontend/kitchen-sink.html`](frontend/kitchen-sink.html) loads
  [`src/dev/kitchenSink/main.tsx`](frontend/src/dev/kitchenSink/main.tsx), which
  hands the page to the shared shell in
  [`src/dev/themedPage.tsx`](frontend/src/dev/themedPage.tsx) (the mockup uses
  it too). `vite build` only bundles `index.html`, so neither this page, the
  mockup nor the component harness (`harness.html`) ever reaches production.
- Side by side is two iframes of the same page, `?theme=light` and
  `?theme=dark`. Each sets `data-theme` on its own document, the same attribute
  the app's theme setting writes. So portals, menus and the canvas grid see
  exactly one theme each, just as they would in the app. Each iframe reports
  its height to the frame around it, so the page scrolls as one.
- The shell gives each page its own stores, which keep their preferences in
  memory, not in `localStorage`, so the pages can't disturb the dev app's open
  tabs and settings, which share the same origin.

### Keeping it current

- **New UI with color:** add it to
  [`KitchenSink.tsx`](frontend/src/dev/kitchenSink/KitchenSink.tsx), or to
  [`Mockup.tsx`](frontend/src/dev/mockup/Mockup.tsx) if it needs store state to
  appear.
- **New color token:** add its name to `TOKENS` in `KitchenSink.tsx` so it gets
  a swatch.
- **Copied class strings:** most entries are the real components. The text
  buttons, text input and select are the exception, because the app only has
  them as class strings repeated across its modals, and the kitchen sink keeps
  its own copy. Their colors come from tokens, so tuning a token shows up
  either way. A change to those class strings themselves has to be copied over
  by hand.

## Mockup: the app in miniature

The **mockup** is a sibling of the kitchen sink: a miniature of the whole app
(tab bar, the toolbar with an open filter holding a problem, the results grid,
the record editor and the now-playing bar), light and dark side by side. It
shows the colors that only appear in context: the grid's artist pills, the
selected row, the playing row's ring, and the active tab. Plain grayscale chrome
isn't the point, but you see it all in place.

```sh
bun run mockup   # vite, opening /mockup.html in your browser
```

| URL                                        | Shows                       |
| ------------------------------------------ | --------------------------- |
| `/mockup.html`                             | Light and dark side by side |
| `/mockup.html?theme=light` / `?theme=dark` | One theme, full width       |

It's [`mockup.html`](frontend/mockup.html) →
[`src/dev/mockup/main.tsx`](frontend/src/dev/mockup/main.tsx) →
[`Mockup.tsx`](frontend/src/dev/mockup/Mockup.tsx), on the same shell as the
kitchen sink. It runs the real components and stores over the component
harness's in-browser stand-in for the API
([`src/dev/harness/mockApi.ts`](frontend/src/dev/harness/mockApi.ts)), seeded
from the harness fixtures. Hot reloading works as on the kitchen sink.

It deliberately has **no visual snapshot**: it's for looking at, and a
full-app screenshot would churn with every layout change. The kitchen sink and
the component stories are what the snapshots cover.

## Optional: VS Code / Codespaces dev container

If you use VS Code, [.devcontainer/devcontainer.json](../.devcontainer/devcontainer.json) lets you run your **whole editor** inside this same container instead of opening a shell with `docker compose run`. It's a supplement — it reuses the exact same `docker-compose.yml` (Dockerfile, cache volumes, UID matching, entrypoint), so nothing about the CLI workflow above changes.

With the **Dev Containers** extension installed, open the Command Palette and choose **"Dev Containers: Reopen in Container."** VS Code builds/starts the compose service, installs `rust-analyzer` and the Claude Code extension inside it, and reopens the workspace at `/workspace`. Your terminal, language server, and Claude Code now all run in the container — so the agent's command execution is confined there too, which is the same isolation goal as running `claude --dangerously-skip-permissions` in the shell.

Notes specific to the dev container:

- It sets `overrideCommand: true` so VS Code keeps the container alive with its own keep-alive process; our `entrypoint.sh` still runs first, so the cache-volume ownership fix still applies.
- The shared `~/.claude` credential mount works the same locally. In **cloud Codespaces** there's no host `~/.claude` to mount, so you'd log into Claude Code separately inside the Codespace.
- The app's port is published by `docker-compose.yml`, exactly as for `docker compose run` (see [Using the app from your host](#using-the-app-from-your-host)), and `RADIOCRATE_PORT` in `.env` applies here too. `devcontainer.json` tells VS Code not to auto-forward port 3000 as well, which could otherwise put a second copy of the app at a different `localhost` port, with its own storage.
- This file is only meaningful to VS Code / Codespaces / the `devcontainer` CLI. Plain `docker compose` users can ignore it.

## Maintenance

- Rebuild the image after changing the `Dockerfile`:

  `docker compose build`

- Wipe the cached build artifacts and crates (forces a clean rebuild):

  `docker compose down -v`

- Bump the Rust version by editing the `FROM rust:1.91-bookworm` line in the `Dockerfile` to match a new host toolchain.

## Keeping table names in step with the schema

The UI speaks of tables in English ("12 tracks", "Edit 2 credits") through the
mapping in `frontend/src/query/entityNames.ts`: table name → `[singular,
plural]`, with multi-word tables written out (`playlist_track` → "playlist
track"). **Whenever a migration adds, renames or drops a table, update
`ENTITY_NAMES` in the same change.** Tables missing from it (user-created ones
found by introspection) are expected, and every use falls back gracefully.

A table outside `main` is keyed as the app names it, by its schema: the app's
own records (saved queries, playlists and their entries, folders, presets)
live in the `app` schema since migration 0018, so they're
`/app/playlist_track` and so on. Backend SQL names them `app.playlist_track`,
and a DML operation sends `schema: "app"` with them (`dmlTable` in
`frontend/src/query/schema.ts`, `APP_TABLES` in `query/appTables.ts`).
Contextual queries live in `metadata` with the rest of what customizes the
user's tables, since migration 0019 (`/metadata/contextual_query`).

## Time zones: every timestamp is UTC

Every timestamp in the database is UTC civil time in a plain `TIMESTAMP`
column, and only the frontend converts to the viewer's local time. The bundled
DuckDB has no ICU (the extension that knows time zones), so its own clock is
UTC, and the backend opens each library with its own extension directory
(`<db-dir>/extensions`) and autoloading off, so ICU can never load mid-session
and switch zones. The whole story, including what it costs (calendar logic in
SQL runs in UTC days) and the alternative that was rejected, is in
[`specs/2026-11-utc-timestamps/decision.md`](specs/2026-11-utc-timestamps/decision.md).

Two practical consequences:

- Querying the database by hand (`duckdb radiocrate.db`, or through
  `--duckdb-server`): the CLI has ICU built in, so `now()::timestamp` there is
  _your_ local time, not the server's UTC. Compare stored values against
  `now() AT TIME ZONE 'UTC'` instead.
- `--duckdb-server` downloads its Quack extension into the library's
  `extensions/` directory, once per library.

## Links between tables

The database declares no foreign keys, because DuckDB can't update a row one
refers to. Links are declared as rows of `metadata.relationship` instead (since
migration 0019): a column of a table (`schema_name`, `table_name`,
`column_name`) holds the primary key of a record of another
(`target_schema_name`, `target_table_name`). A link is one column, and the
target needs a single-column primary key. A column's name means nothing on its
own, so **a migration that adds a link column inserts its relationship row in
the same change**, or Querydown, the record editor and the DML delete check
won't see the link.

The introspection query (`introspection/resources/duckdb.sql`, copied into
`frontend/src/query/schema.ts`) reads the rows into its `links` array, leaving
out any whose column or target table isn't there.

## Changing the schema from the app, and what's locked

The Data structure page and the record editor change the database's structure
through one RPC method, `ddl` (`backend/src/ddl.rs`): a list of operations, run
in one transaction. Tables are made, renamed and dropped; columns added,
renamed, retyped, given a default, made required and dropped; primary keys and
unique constraints added and dropped; links declared. The dialogs are
`frontend/src/components/SchemaDialogs.tsx`, raised with `openSchemaDialog`
and sent with `runDdl`.

The user's own tables and columns sit beside the app's, and only the app's are
out of reach. That's decided by one list, `LOCKED_TABLES` in
`api-schema/src/locked.rs`: every table the migrations create, each with the
columns the migrations give it. What's on it is **locked**, and `ddl` refuses
to rename, alter or drop it. What isn't on it is the user's, including
anything made from a DuckDB client, so nothing has to be registered anywhere.
A locked table still takes new columns, which are the user's to change. A
constraint is locked when it covers a locked column, and so is a locked
table's primary key.

- **A migration that adds, renames or drops a table or column updates
  `LOCKED_TABLES` in the same change**, followed by `cargo xtask gen-api`,
  which writes the list into `api-client/src/locked.ts` for the frontend. A
  backend test compares the list with a freshly migrated database.
- The frontend draws the locks (`LockMark`, the `--lock` color) and grays out
  what would be refused (`query/locks.ts`). The server is what enforces it.
- It's a guard against mistakes, not a security boundary: `POST /api/query`
  and `--duckdb-server` run any SQL.
- New names have to be Querydown identifiers (letters, digits, underscores),
  so a query can say them. The dialogs convert what's typed.
- Renaming or dropping a table or column rewrites the app's records that name
  it (relationships, field and table settings, computed columns, custom
  comparisons, contextual queries, a preset's base table).

### Saved Querydown through a rename or delete

Renaming or deleting a table, column, computed column or custom comparison
first checks every piece of stored Querydown that could name it, using
Querydown's analyzer (`QuerydownAnalyzer.modify`, see the Querydown repo's
`docs/code-mods.md`). The design is
`specs/2026-12-structure-change-codemods/spec.md`.

- **What's checked** (`frontend/src/query/structureChange/world.ts`): saved
  queries and playlists, open pages that aren't saved, presets, computed
  columns, custom comparisons, the tables' Querydown settings, related-record
  fields' sort and display, contextual queries, and the user's prelude.
- **The review** (`StructureChangeModal`, store `s.structureChange`) lists what
  will be updated, what will stop working and why, and offers to remove what
  breaks (delete a query or preset, remove a computed column, reset a setting).
  Removing a computed column or comparison is checked in turn, nested beneath
  it. A rename that touches nothing goes straight through; a removal always
  asks.
- **The write** is one `ddl` request: the plan's own operations (computed
  columns and comparisons it removes), then the user's change, with the
  rewritten Querydown in `rewrites`, which run first. One that matches no row
  fails the whole request.
- **Open pages** take their new definitions but don't run. Their Refresh
  button gets the out-of-date dot.

## Deleting records

A result row's menu has "Delete track…" (one entry per table the row carries a
key for, as with "Edit"), and so does the record editor's actions menu, for the
records it's on. Nothing in the database cascades, and the DML API
refuses a delete that would leave a link dangling, so the frontend works out the
whole deletion before it writes anything, and sends it as one `dml` request.

- **The plan** is `frontend/src/record/deletePlan.ts`: pure, and driven only by
  the introspected tables and `metadata.relationship` rows of every schema, so
  a table of the user's own is followed like the app's. From the records being
  deleted it follows each link both ways, loading what it finds:
  - _Records that refer to a deleted record._ They're deleted with it where the
    referring column is `NOT NULL`. Where it's nullable there's a choice,
    defaulting to keeping them with the column set to NULL.
  - _Records a deleted record referred to_, where no record refers to one
    through that link any more (a file with no track left). Deleting such an
    orphan is a choice, defaulting to leaving it.

  A choice is made once per link, not per record, and whatever it adds to the
  deletion is followed in turn. Planning again after a choice reuses what's
  loaded.

- **The dialog** (`RecordDeleteModal.tsx`, state in `s.recordDelete`) shows a
  checkbox per link reached, checked and disabled where there's no choice. The
  checkboxes are a tree: each plan line has a `parent`, the line whose deleted
  records first led to it (a track's credits sit under "Delete 9 tracks", the
  artists they orphan under the credits). A `file` record is a "file record"
  in its wording, since deleting the audio is a separate checkbox. A
  choice the user changes is kept in `localStorage` (`deleteChoices`, by link:
  `track.album>album`), so the dialog comes up the same way next time.
- **The request** is ordered so that each delete runs after everything that
  refers to its record has gone, with the updates that clear columns first. A
  deletion can be tens of thousands of operations (a rating, with every track
  that has it), which is why the backend makes a run of like operations in one
  statement (`leading_run` in `backend/src/dml.rs`).

- **Audio files.** When the deletion takes `file` records, the dialog has one
  more checkbox, "Delete the audio file from disk", nested under the line that
  deletes the file records (after the lines, when they're what was asked for),
  checked unless the user
  unchecked it the last time (`localStorage` `deleteKeepsAudioFiles`). Checked,
  the request carries `deleteAudioFiles: true`, and the server
  (`backend/src/audio_removal.rs`) removes the audio of every `file` record the
  request deleted, found by comparing the table before and after. It does that
  in step with the transaction: each file is renamed aside, in its own folder,
  before the commit, so a file that can't be removed (a read-only collection)
  fails the request and puts back everything. Only after the commit are they
  removed, and then each folder that leaves empty, and each above it left empty
  in turn, short of the collection's own. A file that's already missing is
  passed over, and a path that leads outside the collection fails the request.
- **Folders left behind.** A folder that would be left with no audio but other
  files (cover art, a cue sheet, a rip log) isn't empty, so it stays unless
  asked. With each plan that takes `file` records, the store asks
  `collection.leftover_folders` which folders those are: for each file, the
  outermost folder above it, short of the collection's, with no audio left
  anywhere in it (an audio file on disk counts, record or not). The dialog
  offers them under the audio's checkbox, "Delete the rest of the folder",
  naming each and what's in it; it's off unless the user turned it on the last
  time (`deleteLeftoverFolders`), and only goes with the audio. Checked, the
  request names them in `deleteFolders`, and the server moves each aside whole
  with the audio, after checking again that it would hold no audio. Unchecked, the audio stays, and the
  next scan finds it and adds it again.
- **Ignoring albums** (`frontend/src/record/ignoreAlbum.ts`, migration 0022).
  Whenever the plan deletes albums, asked for or as orphans of their tracks,
  the dialog offers "Ignore this album in the future", off every time it
  opens, with a field for the reason once checked. It sits under the line that
  deletes the albums, or after the lines when the albums are what was asked
  for. Checked, the albums are deleted as usual, and the request goes on to
  insert an `ignored_album` for each (its own `title` and `year`, copied from
  the album; nothing links it to `album`), and an `artist_ignored_album` for
  each of its main artists: those with the most credits on its tracks, every
  one on a tie, as the album's `main_artists` computed column has it
  (`#credit.artist.name%top(\\%count \d)`). Those are read before the
  deletion and passed to a second plan as `PlanOptions.spare`, so they're never
  deleted as orphans.

## Attachments

An **attachment** is content the user uploads into an **attachment field**: a
column of their own that links to `app.attachment` (a `metadata.relationship`
row, like any link). The design is `specs/2026-11-attachment-fields/spec.md`;
the backend is `backend/src/attachments.rs`.

**Say "attachment", never "file",** for the stored thing, in code and in UI
copy. "File" already means the `file` table and audio files, and filesystem
operations inside the backend. "Upload" is the act, not a noun for what's
stored.

**The store** lives in the database directory, beside the database, so a
`--db-dir` kept elsewhere keeps its attachments with it:

```
<db-dir>/
  attachments/9c/9c41…e2        the content, named by its BLAKE3 hash (its id), no extension
  attachments/.incoming/<uuid>  an upload in progress
  attachments/.trash/9c41…e2    collected (or being deleted), kept 30 days
  thumbnails/v1/9c/9c41…e2/…    thumbnails: <N>.avif per size, or `failed`; disposable
```

The same content uploaded twice is one attachment: one record, one copy on
disk. The record (`id`, `mime`, `size`, `width`, `height`, `added`) is keyed by
the hash. There's no extension because the scanner takes a file for audio by
its extension, and the scanner skips `<db-dir>` besides. Back up
`attachments/` with the database; `thumbnails/` can always be deleted.

**The routes:**

- `POST /api/attachments`: the body is the content itself (not multipart).
  Streamed to `.incoming`, hashed, then renamed into place and recorded.
  Answers the `AttachmentRow`. `413` past `--max-upload-size` (megabytes,
  default 100), `400` when empty. `mime` comes from the first bytes when they
  match a known signature (`sniff`), else the browser's `Content-Type`, else
  `application/octet-stream`.
- `GET`/`HEAD /api/attachments/{id}/content[?download=<name>]`: the content,
  with ranges, an `ETag` of the id and immutable caching. Only the types on an
  inline list (images, PDF, plain text, audio, video) are served under their own
  type; anything else, SVG and HTML included, goes out as
  `application/octet-stream` to download, since these responses come from the
  app's own origin. Every response carries `Content-Security-Policy:
sandbox` (Chrome still shows a PDF under it).
- `GET /api/attachments/{id}/thumbnail?size=N`: an AVIF fitting N × N, never
  enlarged, for N on the ladder 32, 64, … 2048 (anything else is `400`). Made
  on first request from JPEG, PNG, GIF, WebP, BMP or TIFF content (EXIF
  orientation applied, transparency kept) and cached under `thumbnails/v1/`;
  `415` with `{"mime": …}`, the sniffed type or `null`, for anything else,
  AVIF included. It reads no database. Encodes run a few at a time (a
  semaphore of the cores less one), and two requests for one thumbnail make it
  once. Content that won't decode gets a `failed` marker and isn't tried
  again. The thumbnail code is a crate of its own, `thumbnails/`, which the
  workspace's `Cargo.toml` optimizes in debug builds along with the image
  crates it drives (at -O0 a 1024 thumbnail took 15–20 s). The encoder
  settings live beside `THUMBNAIL_VERSION` there, with their timings; bump it
  when they change, and collection clears the old version's folder.

An upload records an image's width and height (after its EXIF orientation),
read from its header; startup fills them in for images recorded without
(`backfill_dimensions`).

Try one by hand:

```sh
curl -s --data-binary @cover.jpg http://localhost:3000/api/attachments
curl -s -o back.jpg http://localhost:3000/api/attachments/<id>/content
curl -s -o thumb.avif 'http://localhost:3000/api/attachments/<id>/thumbnail?size=256'
```

**Deleting.** Deleting an `app.attachment` record through `dml` removes its
content and thumbnails, always (moved aside before the commit, as audio files
are). Deleting the record a field still holds is refused like any dangling
link. Records elsewhere never own an attachment, since several can hold one.

**Collection** runs at startup and every 24 hours (`collect_attachments`). It
deletes the records, added more than 7 days ago, that no attachment field
holds, and moves their content to `.trash`. If a relationship into
`app.attachment` names a column that isn't there (one renamed from a DuckDB
client), it deletes no records and logs a warning, rather than take that
column's attachments for unreferenced. Then it sweeps the disk: content with no record
and abandoned uploads (a day old), thumbnails of another version or of content
that's gone, and trash past 30 days. To bring back something collected, move
`.trash/<id>` to `<id[0..2]>/<id>`, or upload the same content again.

**In the frontend,** an attachment field is made on the Data structure page by
choosing **Attachment** as a column's type (`query/ddl.ts`), and is the sixth
kind of record-editor field, `attachment` (`buildFormFields` makes one for a
link into `/app/attachment`). Its value is the id, saved like any column's.
Content uploads the moment it's chosen or dropped (`AppEnv.uploadAttachment`,
an `XMLHttpRequest` for its progress), and the field then holds the new id as
an unsaved edit. The form reads the records of the ids it holds with raw SQL
(`api/attachment.ts`). URLs, labels and sizes are `query/attachments.ts`'s; the
field is `components/record/AttachmentValue.tsx`, the lightbox
`AttachmentLightbox.tsx`. Both show thumbnails, on the rung covering the
pixels they draw (`thumbnailRung`); the lightbox then swaps in the original
where the browser draws it and it's larger (`lightboxPictures`). An AVIF has no
thumbnail, so its original is shown. In the harness, the fixture's picture is
served by the dev server (`harnessAttachments` in `vite.config.ts`), for the
content and every thumbnail alike, since an `<img>` doesn't go through
`mockApi.ts`'s `fetch`.

**In query results,** a column whose lineage traces to attachment fields only
(`attachmentColumns`) shows thumbnails unless its annotation names a
formatter: `buildResultFromArrow` resolves its formatter to `DEFAULT_THUMBNAIL`
(`resolveColumnMetadata`), so the grid only ever sees a `thumbnail` formatter.
`@{formatter:{type:thumbnail size:48 fit:cover place:right}}` adjusts them, on
any column of ids, and `@{formatter:none}` shows the raw value, turning down
every default (a timestamp's local time too). For that to be known before the
rows are laid out, a schema with attachment fields starts the lineage analysis
as the query is sent and lands the rows with it (`runPage` in
`stores/app/actions.ts`); a schema without any doesn't wait. A thumbnail placed
`left` or `right` sits in a slot at that edge of the row, the other columns
flowing beside it (`computeRowLayout` in `query/fieldLayout.ts`); `inline` is a
cell of its own size. The grid asks `grid/thumbnails.ts`'s loader for the rows
near the screen as it draws (at most 4 requests in flight, a 500-thumbnail
cache, `404` and `415` remembered as glyphs) and redraws as each arrives. In
the harness, `window.__thumbnails.idle()` says when they've all landed, which a
snapshot waits for; the dev server also serves `wide.png`, a `415` for the PDF
and a `404` for the one gone.

## Album covers

`album.cover` is the app's own attachment field (migration 0029, locked), first
in the album's built-in field order and shown after `$id` by the built-in album
display preset, with no annotation: its values are thumbnails because they're
attachments. Covers are found in two places, by `backend/src/covers.rs`:

1. **The album's folder**, through any disc folders (`album_directory`), never
   the collection's root. Pictures named `cover`, `front` or `folder` first,
   then `albumart…` and the like, then anything else; never one whose name says
   `back`, `cd`, `booklet`, `inlay` and so on. The first at least 300 px on its
   shorter side (`GOOD_SIDE`) ends the search.
2. **The tracks' tags,** only when the folder had nothing that good, read one
   track at a time until one has a picture: a front cover, else one of no stated
   kind (an MP4 `covr`). The larger of it and the folder's small picture wins.

Tags are read with **lofty** (`read_properties(false)`, so no audio is
decoded), which covers ID3v2 APIC (MP3, and an ID3 chunk in WAV and AIFF), FLAC
PICTURE blocks (skipping an ID3v2 tag stuck on the front), the base64
`METADATA_BLOCK_PICTURE` comment of FLAC, Ogg Vorbis and Opus, the legacy
`COVERART`, and MP4 `covr`. An APE tag's `Cover Art (Front)` items aren't in
lofty's generic tags, so MP3, APE and WavPack files are read a second time for
them. lofty is pinned at 0.24: 0.25 wants a newer `flate2`, a build dependency of
`libduckdb-sys`, and moving it rebuilds DuckDB (see `backend/Cargo.toml`).

**Files are untrusted.** Nothing is decoded to find a cover: a picture's type
is sniffed from its first bytes (`attachments::sniff`; a `-->` URL "picture"
isn't one), and only types thumbnails can be made of are taken. Its size comes
from its header (`thumbnails::dimensions_of`), under the thumbnail decoder's
limits (16 384 px a side, 512 MiB), so a PNG declaring 50 000 × 50 000 is
refused before anything is allocated. lofty checks every length a file declares
against its allocation limit (16 MiB), a folder picture over 64 MiB is passed
over unread, and a panic in lofty is caught. CMYK and progressive JPEGs go
through `zune-jpeg` like any other (`thumbnails/tests/fixtures`).

**The scanner** looks for a cover for each album it makes, which is to say for
new files only (it never reads a known file's tags again), after classifying
and before the batch (`scanner/album_covers.rs`). Albums are searched in
parallel, each cover is stored by `AttachmentStore::put` (deduplicated by
hash), and its record goes into `app.attachment` in the same transaction as the
album. Files are hashed in chunks rather than read whole. Fixtures for every
odd case are in `backend/tests/fixtures/covers/`, made by `make_fixtures.py`
there (it needs `ffmpeg`).

**"Find cover art…"** is a record action on albums (`album.find_cover` in
`record/actions.ts`), for any number of them. It names the `cover` field
(`fields: ["cover"]`), so the field offers it too, on its record: a button in
the record editor's field and the first entry of its menu, and the now-playing
bar's cover menu when the album has none. Its dialog (`FindCoverModal`, state
`coverSearch`) first reads the albums' titles and covers. "Re-fetch covers",
unchecked every time it opens, leaves out the albums that already have one
(`coverSearchAlbums`): they aren't listed, and with none left, Search is grayed
out. Checked, those albums are listed with the cover they have. Then a
checkbox per channel, "Folder" and "Track metadata", and the search goes one
album at a time through the `album.find_cover` RPC, which reads the album's
tracks under the lock, searches outside it, and sets the album's cover when
one is found (replacing what it had). When any cover changed, and before the
dialog says it's done, the open pages run again, the now-playing bar
refetches, and every record editor showing an album reads it again unless it
holds unsaved changes (`coverWrites`, which `createStores` hands to each
form's `refreshTables`). A new channel (MusicBrainz, say) is a field of
`AlbumFindCoverParams`, a `CoverSource`, and a checkbox.

**The now-playing bar** shows the playing track's album cover at its far left
(`AlbumCover` in `NowPlaying.tsx`), fetched with the track's title, artists and
album (`fetchTrackMetadata`), or a placeholder of the same size, so the play
button stays put. A click enlarges a cover into the attachment lightbox. Its
context menu offers "View album cover", "Find cover art…" when there's none,
and "Hide album cover", which writes `now_playing_album_cover = hidden` to
`settings.settings`: hidden for every track, on every device, until "Show album
cover" in the bar's actions menu deletes the row again. No row means shown.

## Tracks that are part of a file, and the timeline manager

A track needn't be a whole audio file. `track.start_position` and
`track.end_position` (INTERVALs, each NULL at that end of the file) mark out the
stretch of its file that a track is, and several tracks can share one file.
That covers two things: a track with an intro or outro cropped off, and a file
holding several songs, each a track of its own. Almost every track has neither
marker.

- **The rule** is that no two tracks of a file cover the same audio. Nothing in
  the database enforces it. `frontend/src/audio/timeline.ts` is the model that
  keeps to it: a marker stops at the neighboring track, and a new track is cut
  out of one that's there or fills a stretch that none covers. Positions are
  seconds into the file, to the millisecond.
- **Playback** honors the markers in the audio engine (`audio/engine.ts`, "A
  track that is part of a file"). The store tells it each track's stretch
  (`regionOf`): a short list of every track with a marker, read at boot and
  again whenever a track is played (`loadTrackRegions`, `api/timeline.ts`),
  and corrected by the playing track's own metadata read. The engine starts the
  stream at the track's start, counts `position` and `duration` from there, and
  treats the end marker as the track's end: the next track, and a play logged.
  When the next track is the next stretch of the same file, nothing is loaded
  and the stream plays on, so songs that run into each other still do.
- **A track's `duration`** (the built-in computed column, and the album's total
  over it) is the length of its stretch, not of its file.
- **The timeline manager** (`components/TimelineManager.tsx`, state in
  `s.timeline`, actions in `stores/app/timeline.ts`) is the dialog that sets
  the markers, raised by "Manage timeline" on the now-playing bar's menu. It
  opens on the playing track's file and takes the bar's place. Playback isn't
  interrupted either way: opening it only switches the engine to the whole file
  (`inspect`), where positions are the file's, the file's end is a stop rather
  than the next track, and nothing is logged as played. The selected track's
  end marker is a stop too, for playback that gets there from before it
  (`setStopMarker`), so the track's end is heard as it will play; from past
  the marker, playback plays on. Closing it puts the playhead back inside the
  track if it was left outside.
- **The waveform** comes from `GET /api/tracks/{id}/waveform`
  (`backend/src/waveform.rs`): a lowest and highest sample for every 5 ms of
  the file, sent as the server decodes it, so a long file draws from the left
  while the rest is worked out. `audio/waveform.ts` holds it, with coarser
  copies for drawing zoomed out, and `audio/timelineView.ts` draws it on a
  canvas and takes the gestures.
- **The playhead stays in the middle** and the audio scrolls under it. Dragging
  the waveform, pressing it, or pressing the strip of the whole file under it
  all move the playhead, and so do "Go to start" and "Go to end". So "Set
  start here" and "Split track here" (or "Add track here", where no track is:
  the new track starts at the playhead either way) act at the one place the
  eye is already on, and no marker has to be dragged (though the selected
  track's can be, by the grips at their feet). That is also what makes it
  work on a phone.
- **Saving** is one `dml` request (`timelineOperations`): an update for each
  track that changed, and for each new track an insert of the track and of the
  credits it copies. A new track takes its album, disc number and credits from
  the track it was cut out of. It gets no rating, tags or plays. Its track
  number is the next tenth (`12` gives `12.1`), which is why `track_number` is
  a DOUBLE since migration 0024. Nothing is written before Save, and closing
  with unsaved changes asks first.
- **Deleting a track** that shares its file leaves the file alone: the delete
  planner only offers to delete a file no track refers to any more.

Tests: the model, the waveform data and the engine in `src/audio/*.test.ts`, the
store in `stores/app/timeline.test.ts`, the dialog's look in the `timeline/*`
stories, and the real thing in `tests/e2e/timeline.spec.ts`.

## Live updates: what a change on one device does on another

Each device in the foreground holds open `GET /api/events`, a Server-Sent
Events stream that says which kind of data (a _topic_) changed, and refetches
that topic's list. The design is `specs/2026-11-live-updates/spec.md`; the
parts to know when you add to the app:

- **Every write names its topics.** `AppState::write` / `write_mut` take
  the topics the write changes, and announce them once it has checkpointed. A
  write that changes nothing live passes `&[]`. A new RPC method needs a case
  in `dispatch_announces_exactly_its_topics` (`backend/src/rpc.rs`), and the
  frontend's `WRITE_TOPICS` (`frontend/src/stores/liveUpdates.ts`) needs the
  method too, so a refetch waits for this device's own write to land.
- **A new app table needs a place in `TABLE_TOPICS`** (`backend/src/dml.rs`),
  with a topic if the UI treats it as live data, `None` if only query results
  show it. A test fails until it has one. A table a topic is read from also
  goes in `TOPIC_TABLES` (`backend/src/changes.rs`), which the
  `--duckdb-server` fingerprint check reads.
- **Merging keeps this device's unsaved edits.** A refetch merges into state
  through the same helpers the boot loads use (`mergePresets`,
  `mergedComputedColumns`, …, in `stores/app/actions.ts`): an item with a save
  still waiting in the idle queue keeps its local version, and a list that
  came back the same keeps its old reference.
- **A change from elsewhere never re-runs data.** It updates definitions, and
  a page whose compiled SQL no longer matches its rows gets a dot on Refresh
  (`changedElsewhere`). The record editor's sync paths take `{ remote: true }`
  for the same reason. `app.isApplyingRemote()` tells a cross-store rule in
  `createStores()` which kind of change it's looking at.

To watch it work, open the app in two browser tabs (they have different client
ids, so each sees the other's changes) and rename a query in one.

## Logging

Both server binaries (`radiocrate-server` and `radiocrate`) log to **stderr**,
one record per line:

```text
2026-09-11T09:12:33.481-04:00 INFO  backend::scanner: scan complete elapsed_ms=814
2026-09-11T09:12:41.006-04:00 WARN  backend::server: request{method="POST" path="/api/query"}: query rejected sql="SELEC * FROM track" error="Parser Error: syntax error at or near \"SELEC\"\nLINE 1: SELEC * FROM track\n        ^"
```

A record is a timestamp, a level, the emitting module, a fixed message, and
then the variable parts as `key=value` fields. **Every record is exactly one
line**: string values are JSON-encoded, so a four-line DuckDB error arrives as
one `error="…\n…"` field rather than as four log lines, three of which have no
timestamp. That's what makes the output safe to hand to `journald`, `docker
logs`, or a file, and it means `grep` sees whole records.

### Controlling it

|                                                 |                                                                                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `--log-level <error\|warn\|info\|debug\|trace>` | Lowest level to log. Default `info`.                                                                                      |
| `--color <auto\|always\|never>`                 | Default `auto`: color only when stderr is a terminal and `NO_COLOR` is unset, so a redirected or piped log is plain text. |
| `RUST_LOG`                                      | Per-module override, e.g. `RUST_LOG=info,backend::server=debug`. Takes precedence over `--log-level`.                     |

`RUST_LOG=backend::server=debug` turns on the per-request access log
(method, path, status, latency). It's off by default because streaming audio
generates a lot of requests; server errors are logged at `WARN` either way.

`RUST_LOG=backend::stream=debug` logs each transcoded stream as it ends: the
track, the range asked for, the bytes sent, and how it ended (completed, the
client went away, or an error). A client going away is routine — every skip
is one — so only a real failure is logged at `ERROR`.

### Adding log statements

Put the constant part in the message and the variable part in fields:

```rust
use tracing::{debug, error, info, warn};

warn!(path = %file.display(), error = %e, "could not read tags");
```

Use `%` (Display) for anything stringy — errors, `Path::display()`, ids.
`&str`/`String` fields need no sigil, and numbers and booleans are written
unquoted so they stay parseable as numbers. Avoid `error!("failed: {e}")`:
interpolating into the message defeats both the escaping and the field
structure. The module path is recorded automatically, so messages don't need a
`"scanner: "` prefix of their own.

[`backend/src/log.rs`](backend/src/log.rs) has the formatter and the fuller
version of these rules.

## Cross-compiling for the Raspberry Pi (home-lab deployment)

The production binary (`radiocrate`) can be cross-compiled from an x86
laptop for a Raspberry Pi 4 Model B (BCM2711, Cortex-A72, 32-bit Raspberry Pi
OS userland, target triple `armv7-unknown-linux-gnueabihf`). Two dependencies
— `duckdb-sys` and `audiopus_sys` — compile bundled C/C++ from source, so this
needs a real cross C/C++ toolchain, not just `rustup target add`. We use
[`cross`](https://github.com/cross-rs/cross), which runs the build inside a
Docker image with the right armhf gcc/g++ and sysroot wired up for
`cc-rs`/`cmake-rs`.

**Why a custom image, and why glibc instead of musl.** This took two false
starts, worth recording so nobody re-treads them:

1. The obvious approach is `cross`'s _default_ image for
   `armv7-unknown-linux-gnueabihf` (glibc). But that image links against a
   newer glibc (2.38) than Raspberry Pi OS Bookworm ships (2.36) — the
   resulting binary fails at runtime with
   `version 'GLIBC_2.38' not found (required by ./radiocrate)`, since glibc
   only guarantees backward compatibility, not forward.
2. To sidestep libc-version matching entirely, we tried
   `armv7-unknown-linux-musleabihf` (static musl — no runtime libc dependency
   at all). It compiled and ran, but **crashed the process** the moment any
   query touched a DuckDB code path that throws a C++ exception (introspection
   queries did; a plain `SELECT count(*)` didn't), with
   `libunwind: personality function returned unknown result` /
   `_Unwind_Resume() can't return` / `Aborted`. Cause: Rust's musl targets
   statically link LLVM's `libunwind`, while DuckDB (compiled by the cross
   image's GCC) throws real C++ exceptions expecting GCC's own unwinder —
   mixing the two across a throw is a known, ABI-incompatible combination,
   and it's worse on 32-bit ARM specifically because ARM's exception-handling
   ABI (EHABI) is more fragile across toolchains than the DWARF-based scheme
   x86_64/aarch64 use. This wasn't a one-off bug in one query — it's a
   landmine anywhere in DuckDB's C++ internals that throws, which is
   architecturally central to how DuckDB reports errors.
3. So: **glibc, via [a custom Docker image](../docker/cross-armv7-gnueabihf.Dockerfile)**
   based on `debian:bookworm-slim` — the same OS release Raspberry Pi OS is
   built on, so its glibc (2.36) matches exactly. This also keeps Rust and
   DuckDB's C++ sharing the _same_ system `libgcc_s` unwinder instead of two
   incompatible ones, which structurally avoids the musl crash rather than
   patching around one symptom of it. Bonus: glibc's allocator is more mature
   than musl's for DuckDB's allocation-heavy query engine, so this also
   removes a performance question mark, not just a stability one.

If you're chasing broad multi-distro portability for an eventual public
release, note that glibc's compatibility is backward-only: a binary built
against Bookworm's glibc 2.36 runs on essentially any current mainstream
distro with glibc ≥ 2.36 (comparable to how Python's "manylinux" wheels work)
— you don't need a fully static musl binary to get "install almost anywhere"
portability, just a not-too-new glibc baseline. The gap that leaves is
musl-based distros (Alpine etc.), which would need revisiting the musl
exception-handling problem specifically if it ever becomes a real ask.

**Confirming the target triple: don't trust `uname -m` alone.** Raspberry Pi
OS's 32-bit image still boots a 64-bit-capable kernel (the `-v8` kernel
variant), and `uname -m` reports the _kernel's_ architecture, not the
userland's — so it prints `aarch64` even on a fully 32-bit userland. The
reliable check is the actual bitness of an installed binary:

```sh
file /bin/bash
```

If that says `ELF 32-bit ... ARM, EABI5 ... interpreter /lib/ld-linux-armhf.so.3`,
you're on the 32-bit userland and want `armv7-unknown-linux-gnueabihf` (as
below). If it says `ELF 64-bit ... ARM aarch64 ... interpreter
/lib/ld-linux-aarch64.so.1`, you're on 64-bit Raspberry Pi OS and want
`aarch64-unknown-linux-gnu` instead — check that target's glibc version
against your Pi's before relying on the default `cross` image for it, for the
same reason described above — and swap the target triple everywhere below
(`.cargo/config.toml`, `Cross.toml`, the Dockerfile, `xtask`'s
`build_release_pi`) if that's your case.

**This must run on a host with a Docker daemon** — not from inside this
project's own dev container (above), which doesn't nest Docker. Run it
directly on your laptop.

### One-time setup (on your x86 laptop, not in the dev container)

1. Install Docker (if you don't already have it).
2. Install `cross` (the crates.io release lags behind fixes, so install from git):

   ```sh
   cargo install cross --git https://github.com/cross-rs/cross --locked
   ```

3. That's it — `cross` installs the `armv7-unknown-linux-gnueabihf` Rust
   target itself inside its build container; you don't need
   `rustup target add` on the host.

### Building

```sh
cargo xtask build-release-pi
```

This builds the frontend (same as `build-release`), then runs:

```sh
cross build --profile release-pi --target armv7-unknown-linux-gnueabihf -p radiocrate
```

producing a single self-contained binary (the frontend is embedded via
`rust-embed`) at:

```
target/armv7-unknown-linux-gnueabihf/release-pi/radiocrate
```

Copy that one file to the Pi and run it — no other assets needed.

The **first** build will take longer than usual: `cross` builds our custom
image (`docker/cross-armv7-gnueabihf.Dockerfile`) from scratch before it can
build the crate. Docker caches that image afterward, so subsequent builds
only rebuild it if the Dockerfile changes.

If you have `sccache` (or any other `rustc-wrapper`) configured globally on
your host, `cargo xtask build-release-pi` strips those env vars before
invoking `cross` — our custom image doesn't have `sccache` installed, and
`cross` would otherwise forward the setting in and break the build with
`could not execute process "sccache rustc -vV"`.

### Notes / things to revisit if hardware changes

- **CPU tuning is hardware-specific.** [`.cargo/config.toml`](../.cargo/config.toml)
  sets `-C target-cpu=cortex-a72` for the `armv7-unknown-linux-gnueabihf`
  target, matching the Pi 4's Cortex-A72 cores. If you ever deploy to
  different hardware (e.g. a Pi 5's Cortex-A76, or a 64-bit Raspberry Pi OS
  install), both this flag _and_ the target triple need to change — CPU
  tuning is per-microarchitecture, and a mismatch can make LLVM emit
  instructions the actual CPU doesn't support, not just miss optimizations.
- **`release-pi` profile** (root `Cargo.toml`) enables fat LTO,
  `codegen-units = 1`, and symbol stripping for a smaller/faster binary. It's
  a separate profile from `release` specifically so this doesn't slow down
  ordinary x86 release builds — worthwhile here only because this is built
  rarely, not on every iteration.
- **NEON.** The generic `armv7-unknown-linux-gnueabihf` Rust target defaults
  to `vfpv3-d16` (no NEON SIMD), since that target also covers ARMv7 hardfloat
  boards without it. The Pi 4's Cortex-A72 does have NEON, so
  `.cargo/config.toml` adds `-C target-feature=+neon` for the Rust side, and
  [`docker/cross-armv7-gnueabihf.Dockerfile`](../docker/cross-armv7-gnueabihf.Dockerfile)
  bakes in a matching `-mfpu=neon` `CFLAGS`/`CXXFLAGS` for the bundled C/C++
  builds (Opus, DuckDB) — both need to agree, or compiling Opus's ARM NEON
  intrinsics file fails with "target specific option mismatch". You'll see a
  `warning: unstable feature specified for '-Ctarget-feature': 'neon'` during
  the build — that's expected and harmless (32-bit ARM's `neon` feature isn't
  on rustc's stable allowlist, but it still works when passed explicitly).
- If a future dependency needs a system library (via `pkg-config`) rather
  than building bundled C/C++, add it to the `apt-get install` list in
  [`docker/cross-armv7-gnueabihf.Dockerfile`](../docker/cross-armv7-gnueabihf.Dockerfile).
  Not needed today — `duckdb-sys` and `audiopus_sys` both vendor and build
  their own C/C++ sources.
- **Why a custom image instead of extending cross-rs's default one.** We
  build entirely from `debian:bookworm-slim` rather than
  `FROM ghcr.io/cross-rs/armv7-unknown-linux-gnueabihf:main` because the
  glibc-version problem lives in the _base OS_, not something layered on top
  of it — extending the default image would keep its newer Ubuntu-based
  glibc. `cross` mounts your host's rustup/cargo installation into whatever
  image you use, so the custom image only needs the OS/libc and C/C++
  cross-toolchain, not Rust itself.
- **The image needs a _native_ compiler too, not just the ARM cross-toolchain.**
  `crossbuild-essential-armhf` only provides `arm-linux-gnueabihf-gcc` and
  friends. Build scripts and proc-macros (`libc`, `proc-macro2`, `quote`, …)
  compile and run for the _host_ platform (x86_64), not the Pi, so without a
  native `build-essential` too, the build fails with `linker `cc` not found`
  even though the actual Pi target build never touches that compiler.

## Inspecting the query API endpoint

The query API streams Arrow IPC binary format to the browser. This is great for performance, but cumbersome for troubleshooting.

To inspect the return value of this API, do the following:

1. Find a request in your dev tools and choose "Copy as cURL".
1. Paste into your terminal, appending "-o response.arrow" to run the API request and save the response to an arrow file.
1. Start duckdb in the same directory and run:

   ```
   INSTALL arrow FROM community;
   LOAD arrow
   SELECT * FROM read_arrow('response.arrow');
   ```
