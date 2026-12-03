# Frontend tests

Run from `frontend/` (inside the dev container: `./dc`, then `cd frontend`).

| Command               | What it runs                                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `bun run test:unit`   | Vitest: pure functions and store actions (`src/**/*.test.ts`)                                                    |
| `bun run test:visual` | Playwright over the dev server: component snapshots, light and dark, and behavioral specs ([`visual/`](visual/)) |
| `bun run test:e2e`    | Playwright against the real `radiocrate` server and a real database ([`e2e/`](e2e/))                             |

Which kind of test a question belongs in, and the rules for writing each, are in
[`AGENTS.md`](../../AGENTS.md) ("Writing visual snapshot tests" and "Writing
E2E tests").

Both Playwright scripts first run `playwright install chromium`, which fetches
the browser matching the pinned `@playwright/test` (a no-op once it's there).
The container already has the browser's OS libraries; on a host, install them
once with `bunx playwright install-deps chromium`.

## Visual snapshots

```sh
bun run test:visual                                  # compare against the baselines
bun run test:visual -- query.spec.ts                 # one file
bun run test:visual -- --update-snapshots=changed    # rewrite the baselines that differ
```

Snapshots render **one component at a time** through the component harness
([`src/dev/harness/`](../src/dev/harness/)): a story in `stories.tsx` puts the
component in a state, and a test calls `openStory(page, id, colorScheme)` and
shoots the stage. Baselines are committed under
`visual/__screenshots__/<light|dark>/<story id>.png`. A mismatch writes a
transient `*-actual.png` beside it (gitignored).

- **A diff is a real change.** Screenshots are taken in the dev container, so a
  diff isn't font or GPU drift. Run them there.
- **Pass `=changed`.** A bare `--update-snapshots` (what `test:visual:update`
  runs) may only write missing baselines, and leave changed ones alone.

The behavioral specs in the same folder drive the assembled app with canned
data, through the URL parameters of
[`src/dev/seed.ts`](../src/dev/seed.ts).

## End-to-end tests

The E2E suite runs the production frontend against a debug `radiocrate` server,
one server per test, each on a fresh copy of the realistic sample library. The
design is [`specs/2026-11-e2e-tests/spec.md`](../../specs/2026-11-e2e-tests/spec.md).

```sh
(cd .. && cargo xtask e2e-build)                     # after a backend change
bun run test:e2e                                     # the whole suite
bun run test:e2e -- record.spec.ts                   # one file
E2E_LOOK=1 bun run test:e2e -- -g "retitle"          # save a PNG at each look() step
bun run test:e2e:update -- record.spec.ts            # rewrite that file's baselines
```

Before the first test, the run ([`e2e/support/globalSetup.ts`](e2e/support/globalSetup.ts)):

- **refuses a stale server binary.** If anything in the backend's sources is
  newer than `target/debug/radiocrate`, it stops and says to run
  `cargo xtask e2e-build`. It never runs cargo itself. That build reuses the
  DuckDB that `cargo test -p backend` compiled, so it costs our own crates plus
  a link (about 45 s).
- **rebuilds `frontend/dist`** when the frontend's sources are newer. The debug
  binary reads `dist/` from disk, so it needn't be recompiled.
- **rebuilds the template database** in `target/e2e/template/` when the sample
  collection, its generator, the migrations or the scanner change. It's the
  realistic sample library generated as if it were 2026-01-15 12:00 UTC, with
  the server's clock pinned there too, so relative times read the same on every
  run.
- **holds the pixel budget:** at most 12 screenshot baselines in the suite.

A failed test keeps its database under `target/e2e/run/`, and a screenshot, a
trace and the server's log under `test-results/e2e/`.
