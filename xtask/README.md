# xtask

Build orchestration, run as `cargo xtask <command>` from anywhere in the repo.

| Command | What it does |
| --- | --- |
| `build-release` | Builds the frontend, then the production binary. See below |
| `e2e-build` | Builds the debug `radiocrate` the E2E suite serves, reusing the DuckDB `cargo test -p backend` compiled |
| `vendor-querydown` | Builds the pinned Querydown's JS packages into `frontend/vendor/` |
| `gen-api` | Regenerates the TypeScript API client in [`api-client/`](../api-client/README.md) from `api-schema` |
| `icons` | Regenerates the icon set from [`branding/logo.svg`](../branding/README.md) |
| `clean-web` | Removes `frontend/dist` |
| `build-release-pi` | Unsupported: see [`docker/raspberry-pi.md`](../docker/raspberry-pi.md) |

## `build-release`

1. **`vendor-querydown`** (below).
2. **`bun install --frozen-lockfile`, then `bun run build`** in `frontend/`.
   The install takes exactly what `bun.lock` records: if that no longer matches
   `package.json`, the build stops, and you run `bun install` in `frontend/` and
   commit `bun.lock`. The build writes `frontend/dist/`, including the service
   worker.
3. **`cargo build --release -p radiocrate`,** which embeds `frontend/dist/` in
   the binary.
4. **Copies the binary to `dist/radiocrate`** (gitignored). It's self-contained:
   that one file is the whole app. `target/release/radiocrate` is the same
   binary.

It needs Bun 1.2 or later (the dev container pins the version, `BUN_VERSION`
in the `Dockerfile`), `wasm-pack` and `git`.

## `vendor-querydown`

The frontend compiles Querydown in the browser, and its editors highlight and
complete it, through two packages built from the Querydown revision pinned as
`QUERYDOWN_REV` in [`src/main.rs`](src/main.rs):

- `querydown-js`, the compiler as WASM, built with `wasm-pack`;
- `querydown-codemirror`, the editors' CodeMirror support, built with Bun.

It checks Querydown out under `target/querydown-src/`, builds both into
`frontend/vendor/` (gitignored), where `frontend/package.json` points, then
reinstalls them into `frontend/node_modules` (Bun copies `file:` packages and
wouldn't otherwise pick up a rebuild) and clears Vite's pre-bundled deps. Run it
after changing the pin. `build-release` runs it too.
