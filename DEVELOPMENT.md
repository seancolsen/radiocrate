# Developing RadioCrate

RadioCrate is a Rust server ([`backend`](backend/README.md)) and a React app
([`frontend`](frontend/README.md)), built into one binary
([`radiocrate`](radiocrate)). Development happens in a Docker container that
has the whole toolchain, and you run commands in it from the host with
[`./dc`](dc).

## Setup

```sh
docker compose build                           # once, and after changing the Dockerfile
docker compose run --rm --service-ports dev    # start the container, in a terminal you leave open
```

Or open the repo in VS Code and run **Dev Containers: Reopen in Container**.
If your UID isn't 1000, or port 3000 is taken on your machine, see
[`docker/README.md`](docker/README.md).

## The `./dc` command

`./dc` runs a command in the dev container from a terminal on the host:

```sh
./dc cargo check     # run one command
./dc                 # open a shell
```

It finds the running container, whether VS Code or `docker compose run`
started it, and runs the command there as the `dev` user, in `/workspace` (the
repo), through a login shell. The container has to be running already. In a
shell that's already inside the container (VS Code's terminal, or `./dc`
alone), leave the prefix off.

## Build and run

```sh
./dc cargo xtask build-release
./dc ./target/release/radiocrate serve sample-data/realistic/collection
```

Then open <http://localhost:3000>. The first build takes a long time because it
compiles DuckDB; later ones reuse it. What `build-release` does is in
[`xtask/README.md`](xtask/README.md).

To publish a release on GitHub, see [`RELEASING.md`](RELEASING.md).

## Sample data

**[`sample-data/realistic/`](sample-data/realistic/README.md)** is the library
to develop against: six real albums, 63 tracks of silent audio with real tags
and covers, and a rating and a play history for every track. The audio files
are committed. The database isn't, so build it once, and again after a
migration or whenever the play history looks stale (plays are dated relative to
when it's built):

```sh
./dc ./sample-data/realistic/generator/generate_database.py
```

Serving the collection before that works too, but the onboarding page scans it
without the ratings and plays. How to change the albums, tracks or covers is in
[Regenerating](sample-data/realistic/README.md#regenerating).

## Checks

| | |
| --- | --- |
| Rust | `./dc cargo check`, `./dc cargo clippy`, `./dc cargo fmt` |
| Backend tests | `./dc cargo test -p backend` |
| Frontend | in a `./dc` shell, from `frontend/`: `bun run typecheck`, `lint`, `format:check`, `test:unit` |
| Visual and E2E tests | see [`frontend/tests/README.md`](frontend/tests/README.md) |

Two things to know about cargo here:

- **One `-p` per command.** `cargo test --workspace`, or several `-p` at once,
  can recompile DuckDB from scratch, which takes 20 minutes or more.
- **One cargo command at a time.** Two at once can run the host out of memory.

## Working on the frontend with hot reload

Run the API server alone, and Vite's dev server in front of it:

```sh
./dc cargo run -p backend -- serve sample-data/realistic/collection
./dc bash -c 'cd frontend && bun run dev'      # in a second terminal
```

Vite serves the app at <http://localhost:5173>. Its port isn't published by
`docker-compose.yml`, but VS Code forwards it. More in
[`frontend/README.md`](frontend/README.md).

## Where things are

| | |
| --- | --- |
| [`backend/`](backend/README.md) | The server: API, database and migrations, scanner, streaming |
| [`frontend/`](frontend/README.md) | The React app (Bun and Vite, not a cargo crate) |
| [`radiocrate/`](radiocrate) | The production binary: `backend` plus the embedded frontend |
| [`api-schema/`](api-schema), [`api-client/`](api-client/README.md) | The API's types in Rust, and the TypeScript client generated from them |
| [`introspection/`](introspection) | The schema introspection query that the server and the app share |
| [`track-lineage/`](track-lineage/README.md) | WASM that traces query result columns back to tables |
| [`thumbnails/`](thumbnails) | Image thumbnails for attachments |
| [`xtask/`](xtask/README.md) | `cargo xtask`: builds and code generation |
| [`scripts/`](scripts) | [`release.sh`](RELEASING.md), which cuts a release |
| [`sample-data/`](sample-data/realistic/README.md) | Sample collections to develop and test against |
| [`specs/`](specs) | Designs and decisions, one folder per feature |
| [`docs/`](docs) | User docs beyond the README |
| [`docker/`](docker/README.md) | The dev container |

[`AGENTS.md`](AGENTS.md) has the rules the code follows: React and store
conventions, UX standards, UTC timestamps, locked tables, testing. They apply to
people as much as to agents.

## Notes beside the code

- **Schema changes:** [`backend/src/migrations/`](backend/src/migrations/README.md),
  and [`frontend/src/query/structureChange/`](frontend/src/query/structureChange/README.md)
  for changes made from the app
- **Logging, live updates, inspecting `/api/query`:** [`backend/`](backend/README.md)
- **Attachments:** [`backend/src/attachments/`](backend/src/attachments/README.md)
- **Album covers:** [`backend/src/covers/`](backend/src/covers/README.md)
- **Deleting records:** [`frontend/src/record/`](frontend/src/record/README.md)
- **Tracks that are part of a file, and the timeline manager:** [`frontend/src/audio/`](frontend/src/audio/README.md)
- **Kitchen sink, mockup and component harness:** [`frontend/src/dev/`](frontend/src/dev/README.md)
- **Icons:** [`branding/`](branding/README.md)
