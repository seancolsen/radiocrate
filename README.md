# RadioCrate

A client-server app for managing and playing your personal collection of music files.

## Workspace layout

| Crate | Kind | Purpose |
|---|---|---|
| [`backend`](backend) | lib + bin (`radiocrate-server`) | Server logic (axum, DuckDB, scanner, audio stream). The bin is the dev API server. |
| [`frontend`](frontend) | React SPA (not a cargo crate) | **Production frontend** — a web-native DOM app built with React + Vite + Bun. Its `dist/` output is embedded by `radiocrate`. |
| [`radiocrate`](radiocrate) | bin (`radiocrate`) | **Production single binary** — depends on the `backend` lib and embeds the frontend's `frontend/dist/`. |
| [`xtask`](xtask) | bin | Build orchestration (`cargo xtask build-release`). |

## Development

Build artifacts are split into two binaries so the UI can iterate without rebuilding the backend (and vice versa). The native UI talks to the API over HTTP on `localhost:3000`.

### Run the API server

```sh
cargo run -p backend -- serve /path/to/music
```

Options:

- `--port <PORT>` (default `3000`)
- `--db-dir <DIR>` — the directory holding the database, `radiocrate.db`
  (default `.radiocrate` in the collection root). It is created if it doesn't
  exist yet.
- `--duckdb-server` — let DuckDB clients, such as the `duckdb` CLI, query the
  database while the server runs. See [Connecting DuckDB
  clients](#connecting-duckdb-clients).
- `--duckdb-server-port <PORT>` (default `9494`) — the port for `--duckdb-server`

The server doesn't scan the collection as it starts. A collection that has
never been scanned opens the web UI to an onboarding page, which runs the first
scan and shows its progress; after that, re-scan from the Settings menu.

To scan a collection into its database without serving anything, use `scan` in
place of `serve`. It takes the collection path and `--db-dir`, and exits when
the scan finishes.

### Run the frontend (dev)

In a separate terminal:

```sh
cd frontend
bun install   # first time only
bun run dev
```

Vite serves the app with hot-module reload; it talks to the API server on
`http://localhost:3000`. Its checks are `bun run typecheck | lint | format:check | build`
and the Playwright visual snapshots (`bun run test:visual`).

## Production build

The production binary is a single executable that starts a web server, serves the API under `/api/*`, and serves the React frontend at `/`. All static assets (HTML, JS, CSS, icons, service worker, etc.) are embedded into the binary.

### One-time setup

Install [Bun](https://bun.sh) 1.4.2, the frontend's package manager and runtime
and the version the dev container pins (`BUN_VERSION` in the `Dockerfile`).
`cargo xtask` refuses anything older than 1.2, which would ignore
`frontend/bun.lock`.

```sh
curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.2"
```

Rust needs no separate pin: `rust-toolchain.toml` names the exact version, and
rustup installs it on the first `cargo` command.

### Build

```sh
cargo xtask build-release
```

This runs:

1. `cargo xtask vendor-querydown` (below) — builds Querydown's JS packages, which the frontend depends on, into `frontend/vendor/`.
2. `bun install --frozen-lockfile` then `bun run build` in [frontend/](frontend) — installs exactly what `bun.lock` records (if it no longer matches `package.json`, the build stops: run `bun install` in `frontend/` and commit `bun.lock`), then builds the React app with Vite and emits `frontend/dist/` (including a Workbox-generated `sw.js`; precache revisioning is handled by `vite-plugin-pwa`, so there is no separate stamping step).
3. `cargo build --release -p radiocrate` — builds the production binary, embedding `frontend/dist/` via `rust-embed`.
4. Copies the binary to `dist/radiocrate` (git-ignored). It's self-contained, so that one file is the whole app.

The resulting binary is at `dist/radiocrate`.

### Run

```sh
./dist/radiocrate serve /path/to/music
```

Subcommands and options match the dev API server (`serve` / `scan`, `--port`,
`--db-dir`, `--duckdb-server`). The web UI is served at `http://localhost:<port>/`; the API at `http://localhost:<port>/api/*`.

### Build Querydown's JS packages

```sh
cargo xtask vendor-querydown
```

The frontend compiles Querydown in the browser, and its editors highlight and
complete it, through two packages built from the Querydown revision pinned in
[`xtask/src/main.rs`](xtask/src/main.rs) (`QUERYDOWN_REV`): `querydown-js`, the
compiler as WASM (built with `wasm-pack`), and `querydown-codemirror`, the
editors' CodeMirror support (built with Bun). This builds both into
`frontend/vendor/` (gitignored), where `frontend/package.json` points, then
reinstalls them into `frontend/node_modules` (Bun copies `file:` packages there
and wouldn't otherwise pick up a rebuild) and clears Vite's pre-bundled deps.
Run it after changing the pin. `build-release` runs it too.

### Clean the frontend build

```sh
cargo xtask clean-web
```

## Connecting DuckDB clients

DuckDB lets only one process open a database file at a time. While RadioCrate
is running, `duckdb .radiocrate/radiocrate.db` fails with `Could not set lock
on file`, even with `-readonly`. To query the database anyway, start RadioCrate
with `--duckdb-server`. It then serves its database over DuckDB's Quack
protocol, and the DuckDB CLI, or any other DuckDB 2.0 client, can attach to
it.

### 1. Start RadioCrate with the server on

Pick a token. Clients present it to connect, and it must be at least 4
characters long.

```sh
export RADIOCRATE_DUCKDB_TOKEN='a-long-random-string'
./dist/radiocrate serve /path/to/music --duckdb-server
```

The dev server takes the same flag: `cargo run -p backend -- serve
/path/to/music --duckdb-server`. Once it's up, the log says:

```text
… INFO  backend::duckdb_server: DuckDB server listening uri="quack:localhost:9494"
```

The server starts before the startup scan, so you can connect while the scan
runs. If you don't set `RADIOCRATE_DUCKDB_TOKEN`, RadioCrate makes up a new
token on every start and logs it on the next line (`generated a DuckDB server
token … token="…"`). Setting the variable keeps the token stable across
restarts, and out of the log.

The server listens on port 9494, DuckDB's default for Quack. Pass
`--duckdb-server-port <PORT>` for another. It only accepts connections from
the same machine.

### 2. Connect with the DuckDB CLI

Use the DuckDB CLI 2.0 or later (`duckdb --version`). In a second terminal,
start it with no database file:

```sh
duckdb
```

Then attach to RadioCrate and route your session there:

```sql
ATTACH 'quack:localhost:9494' AS radiocrate (TOKEN 'a-long-random-string');
CONNECT radiocrate;
```

From then on every statement runs inside RadioCrate, against the live
database:

```sql
SHOW TABLES;
SELECT title FROM track ORDER BY title LIMIT 10;
SELECT count(*) FROM play;
```

`DISCONNECT;` returns you to the CLI's own local, in-memory session. Without
`CONNECT` you can still reach the attached database by name, as in `FROM
radiocrate.track`.

The first time you attach, the CLI downloads DuckDB's `quack` extension, so
that once needs network access. So does the first start of a library with
`--duckdb-server`: RadioCrate keeps its extensions in the library's own
`.radiocrate/extensions/` directory.

Timestamps in the database are UTC, in plain `TIMESTAMP` columns. The CLI
knows your time zone, so `now()::timestamp` there is your local time: compare
stored values against `now() AT TIME ZONE 'UTC'` instead.

Writes you make this way show up in the app too. While the DuckDB server is on
and a device has the app open, RadioCrate checks every few seconds whether the
saved queries, playlists, presets, settings, shortcuts, field and table
settings, or the schema itself have changed, and tells every open device to
reload what did. Changes to other tables, such as tracks and albums, show up
when you refresh the page that lists them, as changes made in the app do.

### Save the token so you can skip the ATTACH

A persistent secret stores the token and the address, so connecting becomes a
single flag. Run this once in the CLI:

```sql
CREATE PERSISTENT SECRET radiocrate (
    TYPE quack,
    TOKEN 'a-long-random-string',
    SCOPE 'quack:localhost:9494'
);
```

After that you can connect from the shell, either interactively or for a single
query:

```sh
duckdb -connect quack:radiocrate
duckdb -connect quack:radiocrate -c "SELECT count(*) FROM track"
duckdb -connect quack:radiocrate -csv -c "SELECT name FROM artist ORDER BY name" > artists.csv
```

DuckDB keeps persistent secrets unencrypted under `~/.duckdb/stored_secrets/`.
If the token changes, run `DROP PERSISTENT SECRET radiocrate;` and create the
secret again.

### From another machine

The server only listens on localhost. To use it from elsewhere, forward the
port over SSH, then connect on your own machine exactly as above:

```sh
ssh -L 9494:localhost:9494 you@radiocrate-host
```

Don't open the port to the network. Quack serves plain HTTP on localhost, and
the token is the only thing protecting the database.

### Before you write anything

A connected client has the same SQL access RadioCrate has, including
`INSERT`, `UPDATE`, `DELETE` and DDL. Reading is always safe. Writing works,
but keep these in mind:

- **Leave the schema alone.** RadioCrate's migrations own the tables. A table
  you alter or drop can break the app or its next migration.
- **Writes can collide.** If you change rows while RadioCrate writes the same
  ones (during a scan, say), DuckDB rejects one of the two with a transaction
  conflict. That could be yours or the app's.
- **Writes aren't checkpointed at once.** RadioCrate checkpoints after each of
  its own writes, but a client's commits stay in the write-ahead log until
  DuckDB checkpoints on its own, RadioCrate next writes, or the app shuts
  down. They're durable either way.

### When it won't start

`--duckdb-server` stops RadioCrate at startup, with the reason in the log,
rather than run without the server you asked for:

- **The `quack` extension couldn't be loaded.** RadioCrate downloads the
  extension from `extensions.duckdb.org` the first time and caches it under
  `~/.duckdb/extensions/`, so the first start needs network access. DuckDB
  publishes no extensions for 32-bit ARM, so the flag doesn't work in the
  Raspberry Pi build (`cargo xtask build-release-pi`).
- **Another program answers on the port.** RadioCrate queries its own server
  once at startup, and stops if the answer comes from a different database or
  doesn't come at all. This usually means another DuckDB process is serving
  the same port. Choose a different one with `--duckdb-server-port`, and use
  that port in your `ATTACH` or secret.

## Installing as an app

RadioCrate is a Progressive Web App: from a browser you can install it to a home
screen, dock or app launcher, after which it runs in its own window with no
browser chrome, its own icon and launch screen, and a service worker that caches
the app itself so it starts without waiting on the network. Playback keeps
driving the OS media controls — lock screen, notification shade, headset
buttons — as it already did in a tab.

### It has to be served over HTTPS

Browsers only allow service workers and installation on a **secure context**:
`https://`, or `http://localhost`. Reaching the server at a bare LAN address
like `http://192.168.1.20:3000` gives you neither on Android Chrome or iOS
Safari — the app still works, it just can't be installed.

RadioCrate doesn't terminate TLS itself; every installation lives on a different
hostname, so that's the administrator's job. Nothing the frontend serves names a
host — the manifest, the service worker scope and every asset URL are
host-relative — so no configuration is needed on our side whichever route you
take:

- **Home lab or laptop** — a [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/)
  pointed at `http://localhost:<port>`. Certificates are handled for you and
  nothing needs to be exposed to the internet directly.
- **VPS** — [Caddy](https://caddyserver.com/) in front of the binary, which
  provisions and renews Let's Encrypt certificates automatically.

### If you put cookie-based auth in front

Cloudflare Access, Authelia, oauth2-proxy and friends all work, but the manifest
needs one thing the rest of the page doesn't. Browsers fetch
`manifest.webmanifest` with **credentials omitted** by default, so your session
cookie doesn't ride along; the auth layer sees an anonymous request and
redirects to its login page on another origin, which the browser then rejects as
a CORS error. The symptom is no install option at all, and a console error
naming the login host. `index.html` therefore requests the manifest with
`crossorigin="use-credentials"`, which is harmless when nothing is guarding the
app.

Two related things to expect:

- If Chrome still won't offer the install, check the Network tab for the
  **icon** requests. Some auth layers block those too, and Chrome needs at least
  one icon of 144px or larger to install.
- Once the app is cached, a launch with an **expired** auth session shows the UI
  rather than the login page — the service worker serves the shell without
  touching the network, and only the `/api` calls fail. Reload to get bounced to
  the login page properly.

### Installing

- **Android (Chrome)** — the ⋮ menu → *Install app* / *Add to Home screen*.
- **Desktop Linux, Windows, macOS (Chrome/Edge)** — the install icon in the
  address bar, or ⋮ → *Cast, save and share* → *Install page as app*.
- **iOS/iPadOS (Safari)** — Share → *Add to Home Screen*. Safari is the only
  browser on iOS that can do this.

### What works offline

The app shell only: the HTML, the JS/CSS bundle, the icons and the manifest.
That's what makes a cold launch instant, and it means opening the app away from
the server gets you the real UI rather than a browser error page.

Your library and your audio are **not** cached — they're served from `/api`,
which the service worker deliberately never touches (cached query results would
go stale invisibly, and caching audio would break seeking, which relies on range
requests). Without a reachable server the app opens but can't load or play
anything.

### Updating

A new build changes the content hashes in the service worker's Workbox precache
manifest, so the worker re-downloads what changed. It installs in the background
and waits rather than taking over mid-session — a surprise reload during playback
is worse than being one version behind for one launch. To take an update
immediately, run `radiocrate.applyUpdate()` in the devtools console.

### Regenerating the icons

Every icon, favicon and iOS launch image is rasterized from
[branding/logo.svg](branding/logo.svg) into `frontend/public/icons/` (committed,
since the production build embeds them). After changing the logo:

```sh
cargo xtask icons
```

That also rewrites the block of `apple-touch-startup-image` `<link>` tags in
[frontend/index.html](frontend/index.html) (between its `<!-- BEGIN generated:
ios-launch-images -->` / `<!-- END ... -->` markers), which has to name every
supported device explicitly.

The master SVG draws the artwork on a black disc. That disc is positioning
scaffolding, not part of the mark: the generator strips it and paints whatever
ground each destination actually needs — full-bleed black where the platform
masks the icon (Android adaptive, iOS home screen, the boot screen's tile), and
nothing at all where the icon is drawn on someone else's surface. If the logo is
ever redrawn without the disc, `cargo xtask icons` fails loudly rather than
guessing.

The `purpose: "any"` icons ship at every size from 16 up to 512, and the
manifest declares all of them. That is deliberate: Chrome installs a Linux PWA
by writing PNGs into `~/.local/share/icons/hicolor/<N>x<N>/apps/` for a fixed
set of sizes, and anything it can't take from a declared icon it resamples —
which is what made the old icon look soft in the GNOME task switcher.

## Code formatting

Uses `rustfmt` with project-specific settings in [rustfmt.toml](rustfmt.toml).

```sh
cargo fmt
```

To check formatting without modifying files:

```sh
cargo fmt --check
```

## Linting

Uses `clippy` with workspace-level lint rules defined in [Cargo.toml](Cargo.toml).

```sh
cargo clippy
```
