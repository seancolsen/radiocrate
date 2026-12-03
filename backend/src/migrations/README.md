# Migrations

Each `NNNN.sql` here is one migration, embedded and run in order by
`MIGRATIONS` in [`../db.rs`](../db.rs). To add one, write the next file and
append its entry there. A library runs whatever it hasn't yet when it opens.

## A schema change updates these in the same change

| When a migration… | Also update |
| --- | --- |
| adds, renames or drops a **table** | `ENTITY_NAMES` in [`frontend/src/query/entityNames.ts`](../../../frontend/src/query/entityNames.ts), the UI's singular and plural names |
| adds, renames or drops a **table or column** | `LOCKED_TABLES` in [`api-schema/src/locked.rs`](../../../api-schema/src/locked.rs), then `cargo xtask gen-api` |
| adds a column that **links** to another table | a `metadata.relationship` row, in the same migration |
| adds an **app table** | `TABLE_TOPICS` in [`../dml.rs`](../dml.rs), and `TOPIC_TABLES` in [`../changes.rs`](../changes.rs) if a live-update topic reads it (see [Live updates](../../README.md#live-updates)) |
| changes the schema at all | the frontend's fixture of a fresh library: `UPDATE_APP_SCHEMA=1 cargo test -p backend the_frontends_app_schema` |

Tests hold most of these: `the_locked_list_is_what_the_migrations_create`,
`the_frontends_app_schema_is_what_the_migrations_create`, and the
`TABLE_TOPICS` test all fail until they match a freshly migrated database.

## Rules

- **Never rebuild one of the app's tables** (the `CREATE TABLE … AS` → drop →
  create → insert pattern of 0007, 0012 and 0017). The user may have added
  columns to it, and a rebuild drops them silently. Use `ALTER`. If a rebuild
  can't be avoided, it needs code to carry the user's columns across.
- **New timestamp columns are `TIMESTAMP`, in UTC,** never `TIMESTAMPTZ`. The
  bundled DuckDB has no ICU, so `TIMESTAMPTZ` can't do arithmetic. The reasoning
  is in [`specs/2026-11-utc-timestamps/decision.md`](../../../specs/2026-11-utc-timestamps/decision.md).
- **The app's own records live in the `app` schema** (since 0018): saved
  queries, playlists and their entries, folders, presets. Backend SQL names
  them `app.playlist_track`, the frontend `/app/playlist_track`, and a DML
  operation sends `schema: "app"` (`dmlTable` in `frontend/src/query/schema.ts`,
  `APP_TABLES` in `query/appTables.ts`). What customizes the user's tables
  (relationships, field and table settings, computed columns, contextual
  queries) lives in `metadata` (since 0019).
- **DuckDB's `ALTER` has limits.** A table with a `CREATE INDEX` on it refuses
  `ALTER`, there's no `DROP CONSTRAINT`, and a dropped index still blocks
  `DROP COLUMN` later in the same transaction.

## Links between tables

The database declares no foreign keys, because DuckDB can't update a row that
one refers to. Links are rows of `metadata.relationship` instead: a column of a
table (`schema_name`, `table_name`, `column_name`) holds the primary key of a
record of another (`target_schema_name`, `target_table_name`). A link is one
column, and the target needs a single-column primary key.

A column's name means nothing by itself, so a link column without its
relationship row is invisible to Querydown, the record editor and the delete
check. The introspection query
([`introspection/resources/duckdb.sql`](../../../introspection/resources/duckdb.sql),
copied into `frontend/src/query/schema.ts`) reads the rows into its `links`,
leaving out any whose column or target table isn't there.

## Table names in the UI

The UI speaks of tables in English ("12 tracks", "Edit 2 credits") through
`ENTITY_NAMES`: table name → `[singular, plural]`, with multi-word names
written out (`playlist_track` → "playlist track"). A table outside `main` is
keyed by its schema (`/app/playlist_track`). Tables missing from it, such as
the user's own, are expected, and every use falls back gracefully. Use
`entityNames`, `nounFor` and `pluralOrRaw` rather than building plurals by
hand.
