# The app's defaults in code, not in seeded rows

**Status:** proposed · **Drafted:** 2026-12-01

A new library starts out set up for music, not bare. Its record editor's
fields are arranged, its tables are ordered, every table has presets, and the
explorer has saved queries of its tracks, albums and artists. Some of that is
defined in code: the computed columns, the custom comparisons and each table's
text search. The rest is rows that migration 0020 (and 0023, for ignored
albums) inserts into the database.

Those rows are a snapshot. Once a library has them, they belong to it, and
the app can't tell a seeded row from one the user wrote. A later release that
wants to change a default can only do it with another migration that guesses
which rows are still as seeded. Querydown's codemods don't help here. They
follow renames and removals, but they can't add a column to the default
display preset, which is the change that prompted this spec.

The computed columns already show the better model. The app's default lives
in code, and a row in the database holds only the user's deviation from it. A
release changes the default by changing the code, and every library that
hasn't customized that thing gets the change.

This spec moves every remaining default to that model. **Migrations 0020 and
0023 become empty**, and a new migration takes the seeded rows out of
libraries that already ran them.

## 1. What's built in today, and what's seeded

### 1.1 Built-ins (code)

| Kind | Where in code | Stored override | "Use the app's" |
| --- | --- | --- | --- |
| Computed columns | `BUILT_IN_COMPUTED_COLUMNS`, `query/computedColumns.ts` | `metadata.computed_column`, same table + name | `expression` null or blank |
| Custom comparisons | `BUILT_IN_COMPARISONS`, `query/customComparisons.ts` | `metadata.custom_comparison`, same table + name | `expression` null or blank |
| Text search, linked record comparison | `BUILT_IN_TABLE_QUERYDOWN`, `query/tableSettings.ts` | `metadata."table"` columns | column null or blank |
| Record display (`/app/playlist`, `/app/query`) | `BUILT_IN_TABLE_QUERYDOWN.recordDisplay` | none (not customizable) | n/a |

They share a pattern, and the rest of this spec reuses it:

- **The built-in is keyed by something stable** (table + name) that a row can
  name too.
- **A row is an override.** Each nullable column of it either replaces the
  built-in's value or, when null, leaves the app's in place.
- **Reset to default** nulls the column, or deletes the row.
- **Built-ins can't be renamed or removed.** They can only be overridden. The
  UI marks them (Built-in / Customized) and offers *Reset to default*.
- **A table the database lacks is passed over**, so a built-in for a dropped
  or renamed table is inert.

### 1.2 Seeded rows (migrations 0020 and 0023)

| Rows | Table | 0020 | 0023 | What they hold |
| --- | --- | --- | --- | --- |
| Table settings | `metadata."table"` | 10 | 2 | `order` for every app table. Record picker sorting and display for track, artist, album, role and tag. |
| Field metadata | `metadata.field` | 59 | 1 | Visibility, order, and embed display/sorting for columns (24), multi-links (7), computed columns (25) and contextual queries (3). |
| Contextual queries | `metadata.contextual_query` | 3 | — | Artist "albums" and "tags", album "tags". Fixed UUIDs that the field rows refer to. |
| Presets | `app.preset` | 29 | 4 | A display and sort preset for every table, a default where it has one, plus a few filters. Fixed UUIDs. |
| Saved queries | `app.query` + `app.source` | 3 + 3 | — | "Tracks", "Albums" and "Artists" in the explorer. Each one names its table's default presets by id. |

### 1.3 Out of scope

- **Ratings and roles** (0003). These are records the user plays with and
  rates against, not settings. They're vocabulary data with fixed ids, and
  they stay where they are.
- **`metadata.relationship` rows.** These declare the schema, not a
  preference (see "Declared relationships").
- **The user's prelude** (`settings.querydown_prelude`). It has had no
  default since 0014.

## 2. Principles

These hold for every kind of default below.

1. **The app's defaults live in code**, in `frontend/src/query/` next to the
   built-ins that already live there (§8). The backend doesn't know them,
   except for the saved-query seed (§4.5).
2. **A row is the user's override, and a null column means "the app's".** A
   row with nothing left to override is deleted. As in 0013: *only what a row
   customizes differs from the default.*
3. **Ids are stable forever.** A built-in preset or contextual query keeps the
   UUID that 0020 gave it, so every saved query, open tab, field row and
   override that already names it keeps working. A new built-in gets a fresh
   literal UUID, written once in code. Never reuse an id or change one.
4. **A built-in names only locked things.** That means locked tables and
   columns (`LOCKED_TABLES`), other built-ins (computed columns and
   comparisons, which can't be renamed or removed), and Querydown's own
   functions. The app's DDL refuses to rename or drop any of those, so no
   structure change can break a built-in, and the codemods (§7) never have to
   rewrite one. A test enforces this (§9).
5. **Overrides are per column, not per row.** If the user makes a built-in
   preset the default, only `is_default` is overridden. Its definition still
   follows the app's. This is what lets a release reach the users who touched
   a preset in some other way.
6. **Customizing freezes only what was customized.** A user who edited the
   album display's definition keeps their text when the app's text changes.
   *Reset to default* brings them the new one.

## 3. The merge, in one place

For each kind, the frontend builds the **effective** list once, in a pure
function over (built-ins, rows), and selects it through a memoized selector.
Everything downstream keeps consuming the effective shape it consumes today:
`Preset`, `TableSettings`, `FieldMetadata`, `ContextualQuery`. Each effective
item carries `builtIn: boolean` and `customized: boolean`, as `ComputedColumn`
does. Writes go the other way. An edit to a built-in item writes (upserts) an
override row holding just the changed columns.

This keeps the change shallow. The compile path, the record form and the
query toolbar don't learn about built-ins. Only the merges, the write actions
and the Data structure page do.

## 4. Strategy per kind

### 4.1 Table settings (`metadata."table"`)

**Built-in:** extend `BUILT_IN_TABLE_QUERYDOWN` (or a sibling map, see §8)
with `order`, `recordPickerSorting` and `recordPickerDisplay` for the app's
tables. The values are 0020's and 0023's. The ignored-album tables take 8.5
and 9.5, after `rating`'s 7.5.

**Record picker:** null means "the app's", which is the built-in if there is
one and otherwise generated (`recordPickerDefaults`). `""` keeps its current
meaning. No schema change.

**Visibility:** no built-in hides a table, so `visible` stays `not null
default true`. No schema change.

**Order is all or nothing per list.** If *any* row in `metadata."table"` has a
non-null `order`, the user has arranged the tables. Their keys are the order,
and the built-in orders are ignored. Otherwise the built-in orders apply.

The first drag on an unarranged list **materializes** every table's effective
order into rows, and then moves the dragged one. This is one write, done
inside `tableMoveOrders`. Mixing the user's keys with the app's would let a
later release reshuffle tables the user placed, so the two are never mixed.
A table that's new to an arranged list falls back to the end in name order,
as it does today.

### 4.2 Field metadata (`metadata.field`)

**Built-in:** `BUILT_IN_FIELD_METADATA`, keyed by table and then by `FieldRef`
(column, multi-link, computed column by name, or contextual query by built-in
id). Each entry is `{ visible?, order?, display?, sorting? }`, with 0020's and
0023's values.

**Schema:** `visible` becomes nullable, with null meaning "the app's", which
is visible unless a built-in hides the field. This is needed because the
built-ins hide fields (`track.id`, `file.hash`, …), and an override row made
only to move a field mustn't un-hide it. DuckDB won't alter an indexed table,
so the migration drops `field_key` around the change and recreates it, as
0021 did for `preset_single_default`.

**Display and sorting:** null means "the app's", which is the built-in if
there is one and otherwise generated (`customizedSpec`). `""` keeps its
current meaning (show the key). On a field that has a built-in, *Reset*
returns to the built-in, not to the generated one. That's what "default"
means for that field. The user who wants the generated text can still write
it.

**Order is all or nothing per table,** for the same reason and with the same
materialize-on-first-arrange rule as §4.1, applied in `fieldMoveOrders` and
`appendFieldOrders`. `appendFieldOrders` already gives an explicit key to a
newly added contextual query, so on an unarranged table it materializes the
built-in orders first.

### 4.3 Contextual queries (`metadata.contextual_query`)

**Built-in:** `BUILT_IN_CONTEXTUAL_QUERIES`: `{ id, table, name, definition }`
with 0020's three, ids unchanged. Their field metadata is in §4.2.

**Override:** a row with the built-in's id, where `name` and `query` are null
for "the app's". `query` is already nullable. `name` is `not null` (0019), so
it needs dropping. If DuckDB refuses that on the keyed table, fall back to
always writing the name into the override: it's a label, so freezing it on
first customization is acceptable. For a row that isn't a built-in, a null
`query` keeps its current meaning (an unwritten query), exactly as
`expression` does on a user's computed column.

**No removal.** As with built-in computed columns, a built-in contextual
query can't be deleted. The user hides its field, which the record editor
already supports. Its menu offers *Hide* and *Reset to default*, not *Delete*.
Renaming is allowed: the name is only a label, since fields refer to the
query by id.

Contextual queries are read by raw SQL and written by `dml`
(`api/contextualQuery.ts`). So this is a frontend change plus at most one
`ALTER`.

### 4.4 Presets (`app.preset`)

This is the kind that motivated the spec, and it has the most surface.

**Built-in:** `BUILT_IN_PRESETS`: `{ id, name, baseTable, section,
definition, filterStrategy, isDefault }`, with 0020's 29 and 0023's 4, ids
unchanged.

**Override:** a row with the built-in's id. `name`, `definition`,
`filter_strategy` and `is_default` become nullable, with null meaning "the
app's". `base_table` and `section` are copied from the built-in, because a
preset can't change table or section. The row's `created_at`/`modified_at`
date the override. A built-in with no row has no timestamps, and the UI shows
none.

**Hiding instead of deleting.** A new nullable `visible` column (null means
visible). *Delete* on a built-in becomes *Hide*. A hidden preset is offered
nowhere new: not in preset menus, and not among a new query's defaults. A
saved query that already uses one keeps working, because hidden isn't gone.
The Data structure page lists hidden presets only while its show-hidden
toggle is on, as it does for hidden tables and fields, with *Show* to bring
one back. A user's own preset still
deletes as today.

**Defaults:**

- Effective `isDefault` is the override's, else the built-in's.
- Making a preset the default writes `is_default = false` overrides for every
  other effective default of that table and section, built-in or not, in the
  same request as the change. The server's `displace_default` keeps handling
  rows. The frontend adds the built-ins, which only it knows.
- If two sort or display presets on one table are still effectively default
  (a library that had its own presets before the built-ins existed, §5.2),
  the **user's own preset wins over a built-in**, and among presets of the
  same kind the first by name wins, as in migration 0007. This is a read
  rule, so it needs no write.
- The `preset_single_default` index keeps guarding the rows. It can't see
  built-ins, and doesn't need to.

**API:** `presets.list` returns rows with the nullable columns (`PresetRow`,
via `cargo xtask gen-api`). The frontend's merge builds `Preset`, which keeps
its current non-null shape plus `builtIn` and `customized`. Writes need
*upsert by id*, because the first edit of a built-in has no row to `UPDATE`.
Either `presets.update` inserts when no row matches, or a new `presets.set`
does. *Reset to default* deletes the row (`presets.delete`). The new columns
go into `LOCKED_TABLES` in the same change.

**Unsaved presets and the idle queue** (`preset-autosave-model`): unchanged.
A built-in is never "unsaved". Editing one defers an override write under
`preset:<id>`, like any other preset.

### 4.5 Saved queries (`app.query`, `app.source`)

Saved queries are the user's documents, not settings. They have folders,
positions, names and play history, and the user moves and deletes them. A
"built-in source" would need an override for every one of those, and it
would gain nothing. What a release would want to change about them is what
they *show*, and they show it through presets they name by id. With §4.4,
those presets are built-ins, so changes reach the saved queries without
touching them.

So these three stay seeded, but **as a new library's first write, not as a
migration**:

- `backend/src/new_library.rs` holds `seed_new_library(conn)`, which inserts
  the three queries and sources 0020 inserts, with the same ids, naming the
  same preset ids.
- `db::get_db` calls it in its own transaction after the migrations, **only
  when the database it opened was at version 0**: a file that has just been
  created. A library that already exists never gets it, whatever version it's
  at. `migrate_through` (tests) doesn't call it.
- A comment beside the seed lists the preset ids it names. A Vitest test
  reads the file and checks each id is a built-in display or sort preset of
  the right table and section. The frontend can import the Rust source as
  text (`?raw`).

This also retires the hand-bump of `meta.version` that skipping 0020 takes
today.

## 5. Existing libraries

There are three kinds of library to consider.

### 5.1 A new library, after this change

0020 and 0023 insert nothing. The built-ins supply every setting, and
`seed_new_library` adds the three saved queries. What the user sees matches
today's new library exactly, with every item reading *Built-in* rather than
as the user's own.

### 5.2 A library that skipped 0020 (Sean's own)

It has no 0020 rows. It may have 0023's, which were conflict-tolerant and ran
everywhere. After the change, the built-ins appear alongside the user's own
customizations, as the computed columns did:

- **Tables and fields:** where the user's rows set something, they win. A
  table whose tables or fields the user arranged keeps its arrangement (the
  all-or-nothing order rule). Only fields with no row of their own pick up a
  built-in's visibility or embed display.
- **Presets:** the 33 built-ins appear in each table's lists. The user's own
  defaults keep winning (§4.4's read rule), so no query changes what it
  opens with. The user hides the built-ins they don't want, or see §10,
  question 1.
- **Contextual queries:** the three built-ins appear as fields, and the user
  hides the ones they don't want.

### 5.3 A library that ran 0020 (every library made since 2026-11-23, the sample DB)

Its seeded rows now look like overrides that restate the built-ins. Left
alone they'd be harmless, but every item would read *Customized*, and no
release would ever reach them, which is the whole problem.

**A new migration (0026, or the next free number) strips them.** It compares
against 0020's and 0023's values, which it carries literally, as 0014 carried
the old prelude's lines:

- **Presets and contextual queries** (by fixed id): null every overridable
  column equal to the seeded value. Delete the row if nothing is left
  overridden.
- **Field metadata** (by table + field): null `visible`, `display` and
  `sorting` where equal to the seed. Null `order` only on a table where
  *every* order still equals the seed. A table the user rearranged keeps all
  of its keys, since it's "arranged" from then on (§4.2). Delete rows left
  with nothing.
- **Table settings:** null the record picker columns equal to the seed. Null
  every `order` only if every table's order is still the seed's (0023's
  computed ones included). Delete rows left `visible = true` with nothing
  else.
- **Saved queries:** left alone. They're the user's, and they already name
  the right ids.

The migration orders its work DDL → reads → updates (see "DuckDB 2 ALTER
limits"). Each kind's schema change (§4.2 `visible`, §4.4's nullable columns
and `visible`) goes first, with the index dropped around it. Then come the
comparisons, which run against values only. Dropping `NOT NULL` on a table
with a primary key (`app.preset`, `metadata.contextual_query`) is untested
here. 0021 showed `ADD COLUMN` works on `app.preset` with its key in place,
but probe `ALTER … DROP NOT NULL` with the DuckDB CLI before writing the
migration.

A library that skipped 0020 runs this too, and it finds nothing of 0020's to
strip.

### 5.4 Emptying 0020 and 0023

Each becomes a comment saying what it used to do and where that went (this
spec), followed by `select 1;` or nothing, so the version still advances. A
library below version 20 then runs it as a no-op. One at 20 or above never
runs it again either way, so editing it in place is safe.

## 6. The motivating change, under this model

> Add the album's duration to the default album display.

Today, this needs a migration that updates `app.preset` row
`e6c56c27-…` where `definition` still equals the seeded text, and does
nothing for anyone who changed it.

After this spec, add `$duration @{…}` to that entry in `BUILT_IN_PRESETS`.
Every library whose album "Basic" has no definition override shows it on the
next load, including libraries where the user only renamed it or made it the
default. A library that rewrote its definition keeps its own text, marked
*Customized*, and *Reset to default* brings the new one. No migration is
needed.

The same holds for a new built-in preset, field arrangement, picker display
or contextual query: it's a code change.

## 7. Structure-change codemods

`query/structureChange/world.ts` walks stored rows. Under §2.4 a built-in
can't be broken by any DDL the app allows, so the uncustomized built-ins need
no dependents. Overrides are rows the user wrote, and they're dependents
already (presets and contextual queries by row, field display/sorting and
table settings by column).

The one change: a dependent built from an override of a built-in preset or
contextual query gets `builtIn: true` and the *reset* remedy, as computed
columns and comparisons already do. A preset dependent's `write` upserts the
override's `definition`. Its `remedied` resets it (deletes the override)
rather than removing the preset.

## 8. Where the code goes

Add `frontend/src/query/builtIns/`, one file per kind:

| File | Holds |
| --- | --- |
| `presets.ts` | `BUILT_IN_PRESETS` and their merge with rows |
| `fields.ts` | `BUILT_IN_FIELD_METADATA` and its merge |
| `tables.ts` | built-in table order and record picker text |
| `contextualQueries.ts` | `BUILT_IN_CONTEXTUAL_QUERIES` and its merge |
| `index.ts` | re-exports, and `BUILT_IN_IDS`, every fixed id, for the uniqueness test |

Write the Querydown as template literals, laid out the way 0020 lays it out,
so it's readable and diffs line by line. Moving the three existing constants
(`BUILT_IN_COMPUTED_COLUMNS`, `BUILT_IN_COMPARISONS`,
`BUILT_IN_TABLE_QUERYDOWN`) in as well is optional, and if done, it's a
separate refactor commit.

`sample-data/realistic/generator/stable_ids.py` keeps a literal id only if a
migration spells it out. The seeded saved queries' ids will now be spelled out
in `new_library.rs`, so `fixed_ids` reads that file too. The e2e template's
`INPUTS` (`support/template.ts`) gains `backend/src/new_library.rs`.

## 9. Testing

**Vitest:**

- **Every built-in compiles** (presets, field display/sorting, picker
  text, contextual queries) under the built-in prelude against the app's
  migrated schema. This is the check 0020's authoring did by hand with a Bun
  probe.
- **Every built-in names only locked things** (§2.4): `analyze({dependencies})`
  over each, and each dependency must be in `LOCKED_TABLES` or be a built-in
  computed column or comparison.
- **Ids:** every built-in id is a unique UUID, and the ids 0020 and 0023 used
  are all still present (a literal list in the test, so removing one fails
  loudly).
- **Merges:** null-means-app's, per-column overrides, `visible` on presets
  and fields, the default read rule and tie-break, and the all-or-nothing
  order with materialize-on-first-arrange.
- **Seed ids:** the saved-query seed names built-in default presets (§4.5).

**`cargo test -p backend`:**

- `a_new_library_starts_with_the_apps_defaults` becomes "a new library is
  seeded with its saved queries and nothing else". `get_db` on a fresh
  directory gives three sources and no metadata or preset rows. `get_db` on
  an existing library adds no sources.
- **The stripping migration:** migrate through 25 with the *old* 0020/0023
  rows loaded from a test fixture (the old SQL, kept under the test module).
  Customize a few rows: rename a preset, make another default, edit one
  definition, rearrange one table's fields, hide a field. Migrate, then check
  that untouched rows are gone and that each customization survives as
  exactly the columns it changed.
- **Preset upsert** of a built-in's override, and *reset*.
- `setup()` in `rpc.rs` and `dml.rs` no longer needs to delete seeded rows.
  Remove those deletions once nothing seeds them.

**E2E:**

- `firstRun.spec.ts` keeps passing unchanged. It's the check that a new
  library looks the same. Update its header comment.
- One new journey in `structure.spec.ts`: edit a built-in preset's
  definition, reload, and see it *Customized*. *Reset to default*, reload,
  and see the app's again. Hide a built-in preset, and see that a new query
  no longer gets it as a default.
- Specs that assume a seeded preset or field arrangement keep working,
  because the effective settings are identical.

**Visual:** harness stories that list presets or render a form for an app
table will now include built-ins. Expect baseline churn in those stories,
and check each diff is just that.

## 10. Open questions

1. **Built-ins on a library that predates them (§5.2).** The recommendation
   is to let them appear, as computed columns did, and let the user hide
   what they don't want. An alternative: 0026 detects a library that skipped
   0020 (it has presets, none with 0020's ids) and writes hidden overrides
   for every built-in preset and contextual query. Today that's exactly one
   library, so it may not be worth the code.
2. **"The app's default changed since you customized this."** An override
   could record the built-in text it was based on (`based_on`), so the Data
   structure page can say the app's default has moved on and offer a diff or
   a reset. This is not needed for the first version.
3. **A "Reset arrangement" action** per table (fields) and for the table
   list, deleting the order keys so the built-in order applies again. It's
   cheap, and probably worth adding with §4.1/§4.2.
4. **Version skew.** A PWA that hasn't updated shows the old built-ins until
   it does, as it already does for computed columns. Two clients on
   different versions can disagree about an uncustomized default. This seems
   acceptable.

## 11. Phases

Each phase moves one kind to code, removes that kind's inserts from 0020 and
0023, and adds that kind's stripping to a new migration. Each one lands alone
and leaves a new library looking the same. Stable ids mean no phase depends
on another's order.

1. **Presets** (§4.4): schema change, upsert API, merge, *Hide* and *Reset*
   on the Data structure page, default rule, codemod remedy. This unblocks
   the album display change.
2. **Field metadata** (§4.2): nullable `visible`, built-in map, per-table
   all-or-nothing order.
3. **Table settings** (§4.1): built-in order and picker text, all-or-nothing
   order for the list.
4. **Contextual queries** (§4.3).
5. **Saved queries** (§4.5): `seed_new_library`, and 0020 and 0023 become
   empty. Update the comments that describe 0020 as the source of defaults
   (`firstRun.spec.ts`, `rpc.rs`, `dml.rs`, `stable_ids.py`).

Phases 2–4 could share one migration if they land together. Phase 1 should
land first, alone.
