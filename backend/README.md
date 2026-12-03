# backend

The server: the API (axum), the database (DuckDB) and its migrations, the
scanner and audio streaming. It's a library, which the production binary
[`radiocrate`](../radiocrate) wraps with the embedded frontend, and a binary of
its own, `radiocrate-server`, which serves the API alone.

Topics with their own notes, beside their code:

- [`src/migrations/`](src/migrations/README.md): what a schema change has to
  update alongside it.
- [`src/ddl.rs`](src/ddl.rs) (its module docs): changing the schema from the
  app, and what's locked. The frontend's side is in
  [`frontend/src/query/structureChange/`](../frontend/src/query/structureChange/README.md).
- [`src/attachments/`](src/attachments/README.md): attachment fields and their
  store.
- [`src/covers/`](src/covers/README.md): finding album covers.
- How the scanner matches files to records: the module docs of
  [`src/scanner/mod.rs`](src/scanner/mod.rs).

## The API server alone

`radiocrate-server` serves the API but not the frontend, for working on the
frontend with Vite's dev server in front (see
[`frontend/README.md`](../frontend/README.md)). It takes the same subcommands
and options as `radiocrate`:

```sh
cargo run -p backend -- serve sample-data/realistic/collection
```

A debug build runs DuckDB about ten times slower than a release build. Before
blaming a query for being slow, try it in release
(`cargo build --release -p backend`, then `./target/release/radiocrate-server`).

## Tests

```sh
cargo test -p backend
```

Keep to one `-p` per command. `--workspace`, or several `-p` at once, has been
known to recompile DuckDB from scratch, which takes 20 minutes or more. Time
zone tests: `TZ=America/New_York cargo test -p backend db::`.

## Logging

Both server binaries log to **stderr**, one record per line:

```text
2026-09-11T09:12:33.481-04:00 INFO  backend::scanner: scan complete elapsed_ms=814
2026-09-11T09:12:41.006-04:00 WARN  backend::server: request{method="POST" path="/api/query"}: query rejected sql="SELEC * FROM track" error="Parser Error: syntax error at or near \"SELEC\"\nLINE 1: SELEC * FROM track\n        ^"
```

A record is a timestamp, a level, the emitting module, a fixed message, and
then the variable parts as `key=value` fields. **Every record is exactly one
line**: string values are JSON-encoded, so a four-line DuckDB error arrives as
one `error="…\n…"` field. That makes the output safe to hand to `journald`,
`docker logs` or a file, and lets `grep` see whole records.

| | |
| --- | --- |
| `--log-level <error\|warn\|info\|debug\|trace>` | Lowest level to log. Default `info`. |
| `--color <auto\|always\|never>` | Default `auto`: color only when stderr is a terminal and `NO_COLOR` is unset. |
| `RUST_LOG` | Per-module override, e.g. `RUST_LOG=info,backend::server=debug`. Wins over `--log-level`. |

- `RUST_LOG=backend::server=debug` logs every request (method, path, status,
  latency). It's off by default because streaming audio makes a lot of
  requests. Server errors are logged at `WARN` either way.
- `RUST_LOG=backend::stream=debug` logs each transcoded stream as it ends: the
  track, the range asked for, the bytes sent, and how it ended. A client going
  away is routine (every skip is one), so only a real failure is an `ERROR`.

### Adding log statements

Put the constant part in the message and the variable part in fields:

```rust
use tracing::{debug, error, info, warn};

warn!(path = %file.display(), error = %e, "could not read tags");
```

Use `%` (Display) for anything stringy: errors, `Path::display()`, ids.
`&str` and `String` fields need no sigil, and numbers and booleans are written
unquoted. Avoid `error!("failed: {e}")`: interpolating into the message
defeats both the escaping and the fields. The module path is recorded
automatically, so messages need no `"scanner: "` prefix.
[`src/log.rs`](src/log.rs) has the formatter and the fuller rules.

## Live updates

Each device in the foreground holds open `GET /api/events`, a Server-Sent
Events stream that says which kind of data (a _topic_) changed, and refetches
that topic's list. The design is
[`specs/2026-11-live-updates/spec.md`](../specs/2026-11-live-updates/spec.md).
What to know when adding to the app:

- **Every write names its topics.** `AppState::write` / `write_mut` take the
  topics the write changes, and announce them once it has checkpointed. A write
  that changes nothing live passes `&[]`. A new RPC method needs a case in
  `dispatch_announces_exactly_its_topics` ([`src/rpc.rs`](src/rpc.rs)), and the
  frontend's `WRITE_TOPICS`
  ([`frontend/src/stores/liveUpdates.ts`](../frontend/src/stores/liveUpdates.ts))
  needs the method too, so a refetch waits for this device's own write to land.
- **A new app table needs a place in `TABLE_TOPICS`** ([`src/dml.rs`](src/dml.rs)),
  with a topic if the UI treats it as live data, `None` if only query results
  show it. A test fails until it has one. A table a topic is read from also
  goes in `TOPIC_TABLES` ([`src/changes.rs`](src/changes.rs)), which the
  `--duckdb-server` fingerprint check reads.
- **Merging keeps this device's unsaved edits.** A refetch merges into state
  through the same helpers the boot loads use (`mergePresets`,
  `mergedComputedColumns`, …, in `frontend/src/stores/app/actions.ts`): an item
  with a save still waiting in the idle queue keeps its local version, and a
  list that came back the same keeps its old reference.
- **A change from elsewhere never re-runs data.** It updates definitions, and a
  page whose compiled SQL no longer matches its rows gets a dot on Refresh
  (`changedElsewhere`). The record editor's sync paths take `{ remote: true }`
  for the same reason. `app.isApplyingRemote()` tells a cross-store rule in
  `createStores()` which kind of change it's looking at.

To watch it work, open the app in two browser tabs (each has its own client id,
so each sees the other's changes) and rename a query in one.

## Inspecting `/api/query`

The query endpoint streams Arrow IPC, which is fast but hard to read. To see a
response:

1. In the browser's dev tools, find the request and choose **Copy as cURL**.
2. Paste it into a terminal, append `-o response.arrow`, and run it.
3. In the same directory, run `duckdb` and:

   ```sql
   INSTALL arrow FROM community;
   LOAD arrow;
   SELECT * FROM read_arrow('response.arrow');
   ```
