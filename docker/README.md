# The dev container

RadioCrate is developed inside a Docker container that has the whole toolchain:
Rust, Bun, wasm-pack, Playwright's browser libraries, the DuckDB CLI, uv and
Claude Code. The main reason is to run **Claude Code with full permissions**
(`claude --dangerously-skip-permissions`) without risk to the host. The
container is defined by the [`Dockerfile`](../Dockerfile) and
[`docker-compose.yml`](../docker-compose.yml) at the repo root.
[`entrypoint.sh`](entrypoint.sh) here fixes the ownership of the cache volumes
as it starts.

## How it's wired up

- **The repo is bind-mounted at `/workspace`,** so an edit on either side shows
  on both.
- **Build output lives in a named volume at `/workspace/target`,** so the
  container's builds don't clobber a host `./target`, and survive the
  container.
- **The cargo registry, cargo git cache and Playwright's browsers** are named
  volumes too, so nothing is downloaded twice.
- **Your host's `~/.claude` and `~/.claude.json` are mounted,** so the container
  reuses your Claude Code login.
- **Port 3000,** where `radiocrate serve` listens, is published on the host's
  loopback interface. See [The app's port](#the-apps-port).

## First-time setup

```sh
docker compose build
```

If your host UID and GID aren't 1000:1000, pass them, so that files made in the
container are yours:

```sh
docker compose build --build-arg USER_UID=$(id -u) --build-arg USER_GID=$(id -g)
```

Or set them once in a `.env` file at the repo root (gitignored), which Docker
Compose reads:

```sh
USER_UID=1001
USER_GID=1001
```

## Starting it

Either open the repo in VS Code and run **Dev Containers: Reopen in
Container** (see [VS Code](#vs-code)), or in a terminal:

```sh
docker compose run --rm --service-ports dev
```

`--rm` removes the container on exit; the volumes stay. `--service-ports`
publishes the app's port, which `docker compose run` otherwise leaves
unpublished. Only one container can hold that port, so open more shells with
[`./dc`](../dc) rather than a second `docker compose run`.

To go straight into Claude Code:

```sh
docker compose run --rm --service-ports dev claude --dangerously-skip-permissions
```

## The app's port

The container's port 3000 is published at `127.0.0.1:${RADIOCRATE_PORT:-3000}`,
so a server started in the container is at `http://localhost:3000` on the host.

- **Choosing the host port.** If 3000 is taken on your machine, set another in
  `.env` (`RADIOCRATE_PORT=3417`) or export `RADIOCRATE_PORT` in your shell,
  which wins over `.env`. The server in the container still listens on 3000.
- **A new port takes a new container.** Docker publishes ports when it creates
  the container: exit and `docker compose run` again, or in VS Code run **Dev
  Containers: Rebuild Container**.
- **Use `localhost`, not the container's IP address.** `http://<container
  IP>:3000` loads, but it isn't a secure context, so `crypto.randomUUID`, the
  clipboard and the service worker are missing and the app breaks in places.
- **Only your machine can reach it.** The port is bound to `127.0.0.1` because
  Docker's published ports bypass host firewalls like `ufw`, and the server has
  no authentication.
- **One port per server.** A browser keeps a service worker and storage per
  origin, so if you also run `radiocrate` natively on the host, give the two
  different ports.

## VS Code

[`.devcontainer/devcontainer.json`](../.devcontainer/devcontainer.json) runs
your whole editor in this same container. It reuses `docker-compose.yml`, so
nothing above changes. With the Dev Containers extension, **Dev Containers:
Reopen in Container** builds and starts the service, installs rust-analyzer and
the Claude Code extension inside it, and reopens the workspace at `/workspace`.

- `overrideCommand: true` keeps the container alive with VS Code's own process.
  `entrypoint.sh` still runs first.
- The port is published by `docker-compose.yml`, and `RADIOCRATE_PORT` applies.
  VS Code is told not to forward port 3000 too, which would put a second copy of
  the app at another `localhost` port, with its own storage. Other ports, such
  as Vite's 5173, it forwards as usual.
- In cloud Codespaces there's no host `~/.claude` to mount, so log in to Claude
  Code inside the Codespace.

## Maintenance

- **After changing the `Dockerfile`:** `docker compose build`.
- **Wipe the build cache and crates** (a clean rebuild of everything, DuckDB
  included): `docker compose down -v`.
- **Rust's version** is pinned by [`rust-toolchain.toml`](../rust-toolchain.toml).
  Keep the `Dockerfile`'s `FROM rust:<version>` on the same one.
- **Bun's version** is `BUN_VERSION` in the `Dockerfile`. A host build should
  use the same: `curl -fsSL https://bun.sh/install | bash -s "bun-v<version>"`.
  `cargo xtask` refuses anything older than 1.2.
- **The DuckDB CLI's version** has to match the DuckDB that `backend` bundles,
  or it can't open the app's database. The `Dockerfile` says where to look.

## Building on the host instead

Nothing requires the container. On a host, install Bun at the pinned version
(above) and `rustup`, which installs the Rust in `rust-toolchain.toml` on the
first `cargo` command. `cargo xtask build-release` also needs `wasm-pack` and
`git`, and says so if they're missing. Run the commands in
[DEVELOPMENT.md](../DEVELOPMENT.md) without the `./dc` prefix.
