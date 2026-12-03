# Changing the schema from the app

The Data structure page and the record editor change the database's structure
through one RPC method, `ddl`: a list of operations run in one transaction. What
it does, what's locked and how it works around what DuckDB can't alter are in
the module docs of [`backend/src/ddl.rs`](../../../../backend/src/ddl.rs). This
is the frontend's side.

- **The dialogs** are [`components/SchemaDialogs.tsx`](../../components/SchemaDialogs.tsx),
  raised with `openSchemaDialog` and sent with `runDdl`. New names have to be
  Querydown identifiers (letters, digits, underscores), so a query can say them;
  the dialogs convert what's typed.
- **Locks are drawn, not enforced, here.** `LOCKED_TABLES`
  (`api-schema/src/locked.rs`) reaches the frontend as `api-client/src/locked.ts`
  through `cargo xtask gen-api`. [`../locks.ts`](../locks.ts) grays out what the
  server would refuse, and `LockMark` (the `--lock` color) marks it on the Data
  structure page. The server is what enforces it, and even that is a guard
  against mistakes, not a security boundary: `POST /api/query` and
  `--duckdb-server` run any SQL.

## Saved Querydown through a rename or delete

This folder. Renaming or deleting a table, column, computed column or custom
comparison first checks every piece of stored Querydown that could name it,
with Querydown's analyzer (`QuerydownAnalyzer.modify`, see the Querydown repo's
`docs/code-mods.md`). The design is
[`specs/2026-12-structure-change-codemods/spec.md`](../../../../specs/2026-12-structure-change-codemods/spec.md).

- **What's checked** ([`world.ts`](world.ts)): saved queries and playlists, open
  pages that aren't saved, presets, computed columns, custom comparisons, the
  tables' Querydown settings, related-record fields' sort and display,
  contextual queries, and the user's prelude. A new place that stores
  Querydown, or a new record that names a table or column inside JSON, has to
  be added here, or a rename leaves it behind.
- **The review** (`StructureChangeModal`, store `s.structureChange`) lists what
  will be updated, what will stop working and why, and offers to remove what
  breaks (delete a query or preset, remove a computed column, reset a setting).
  Removing a computed column or comparison is checked in turn, nested beneath
  it. A rename that touches nothing goes straight through; a removal always
  asks.
- **The write** is one `ddl` request: the plan's own operations (the computed
  columns and comparisons it removes), then the user's change, with the
  rewritten Querydown in `rewrites`, which run first. A rewrite that matches no
  row fails the whole request.
- **Open pages** take their new definitions but don't run. Their Refresh button
  gets the out-of-date dot.
