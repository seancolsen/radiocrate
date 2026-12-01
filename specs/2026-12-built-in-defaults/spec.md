# The app's defaults in code, not in seeded rows

**Status:** implemented 2026-12-01 · **Drafted:** 2026-12-01

A new library starts out set up for music, not bare. Its record editor's
fields are arranged, its tables are ordered, every table has presets, and the
explorer has saved queries of its tracks, albums and artists. Some of that is
defined in code: the computed columns, the custom comparisons and each table's
text search. The rest is rows that migration 0020 (and 0023, for ignored
albums) inserts into the database.

Those rows are a snapshot. Once a library has them, they belong to it, and
the app can't tell a seeded row from one the user wrote. Changing a default in
a later release takes another migration that guesses which rows are still as
seeded. Querydown's codemods don't help: they follow renames and removals, but
they can't add a column to the default display preset, which is the change
that prompted this spec.

This spec moves every remaining default into code, in one of two forms:

- **Settings** (table and field arrangement, record picker text, contextual
  queries) work like the computed columns. The app's default is in code, a
  database row holds only the user's override, and a release changes the
  default for everyone who hasn't overridden it.
- **Presets** work like the built-in Shuffle sort. They're read-only, always
  listed under *Built-in presets*, and the user customizes one by making an
  editable copy of it.

**Migrations 0020 and 0023 become empty.** No library that matters has run
0020, so nothing has to be cleaned up after it (§5).

## 1. What's built in today, and what's seeded

### 1.1 Built-ins (code)

| Kind | Where in code | Stored override | "Use the app's" |
| --- | --- | --- | --- |
| Computed columns | `BUILT_IN_COMPUTED_COLUMNS`, `query/computedColumns.ts` | `metadata.computed_column`, same table + name | `expression` null or blank |
| Custom comparisons | `BUILT_IN_COMPARISONS`, `query/customComparisons.ts` | `metadata.custom_comparison`, same table + name | `expression` null or blank |
| Text search, linked record comparison | `BUILT_IN_TABLE_QUERYDOWN`, `query/tableSettings.ts` | `metadata."table"` columns | column null or blank |
| Record display (`/app/playlist`, `/app/query`) | `BUILT_IN_TABLE_QUERYDOWN.recordDisplay` | none (not customizable) | n/a |
| Shuffle, Playlist order (sort) | `BuiltinPreset`, `query/definition.ts` | none: held inline in the query (`{builtin: {preset: "shuffle", seed}}`) | n/a |

The first three share a pattern, which §4.1–4.3 reuse:

- **The built-in is keyed by something stable** (table + name) that a row can
  name too.
- **A row is an override.** Each nullable column of it either replaces the
  built-in's value or, when null, leaves the app's in place.
- **Reset to default** nulls the column, or deletes the row.
- **Built-ins can't be renamed or removed**, only overridden. The UI marks
  them (Built-in / Customized) and offers *Reset to default*.
- **A table the database lacks is passed over**, so a built-in for a dropped
  or renamed table is inert.

Shuffle sets the second pattern, which §4.4 extends to every preset. The
query toolbar's options menu lists it under a *Built-in presets* heading,
apart from *User-defined presets*. A section that uses it shows a
`BuiltinPresetRow`, with the action that fits it (*Reshuffle*) beside the
name.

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

1. **The app's defaults live in code**, in `frontend/src/query/`, next to
   the built-ins already there (§8). The backend doesn't know them, except
   for the saved-query seed (§4.5).
2. **For settings, a row is the user's override, and a null column means "the
   app's".** A row with nothing left to override is deleted. As in 0013:
   *only what a row customizes differs from the default.* Overrides are per
   column, so a user who only hid one field still gets the app's later
   change to its display.
3. **Presets are never overridden.** A built-in preset is read-only and stays
   listed. Customizing one makes a copy, which is the user's own preset from
   then on (§4.4).
4. **Ids are stable forever.** Saved queries, open tabs and field rows refer
   to built-ins by id, so an id is never reused or changed. A built-in preset
   is keyed `builtin:<table>/<section>/<slug>`. A built-in contextual query
   keeps a fixed UUID, because `metadata.field` names one as a `uuid`. A
   built-in that's retired stays resolvable, unlisted (§4.4).
5. **A built-in names only locked things:** locked tables and columns
   (`LOCKED_TABLES`), other built-ins (computed columns and comparisons, which
   can't be renamed or removed), and Querydown's own functions. The app's DDL
   refuses to rename or drop any of those, so no structure change can break a
   built-in, and the codemods (§7) never have to rewrite one. A test enforces
   this (§9).

## 3. The merge, in one place

For each kind, the frontend builds the **effective** list once, in a pure
function over (built-ins, rows), and selects it through a memoized selector.
Everything downstream keeps consuming the effective shape it consumes today
(`Preset`, `TableSettings`, `FieldMetadata`, `ContextualQuery`), plus a
`builtIn` flag, and `customized` for settings. Writes to a built-in setting
upsert an override row holding just the changed columns.

The compile path, the record form and the query toolbar don't learn about
built-ins, except where they *show* one (§4.4). Only the merges, the write
actions and the Data structure page change.

## 4. Strategy per kind

### 4.1 Table settings (`metadata."table"`)

**Built-in:** extend `BUILT_IN_TABLE_QUERYDOWN` (or a sibling map, §8) with
`order`, `recordPickerSorting` and `recordPickerDisplay` for the app's tables.
The values are 0020's and 0023's. The ignored-album tables take 8.5 and 9.5,
after `rating`'s 7.5.

**Record picker:** null means "the app's", which is the built-in if there is
one and otherwise generated (`recordPickerDefaults`). `""` keeps its current
meaning. No schema change.

**Visibility:** no built-in hides a table, so `visible` stays `not null
default true`. No schema change.

**Order is all or nothing.** If *any* row has a non-null `order`, the user
has arranged the tables. Their keys are the order, and the built-in orders
are ignored. Otherwise the built-in orders apply. The first drag on an
unarranged list **materializes** every table's effective order into rows,
then moves the dragged one, all in one write, inside `tableMoveOrders`.
Mixing the user's keys with the app's would let a later release reshuffle
tables the user placed. A table new to an arranged list lands at the end, in
name order, as today.

**Reset arrangement:** a *Reset arrangement* item in the Data structure
page's tables menu, beside *Show hidden tables*, nulls every table's `order`.
It's shown only while the list is arranged. The built-in order (or name
order, for tables with none) applies again. Visibility is untouched, since a
hidden table stays hidden.

### 4.2 Field metadata (`metadata.field`)

**Built-in:** `BUILT_IN_FIELD_METADATA`, keyed by table and then by
`FieldRef`: a column, a multi-link, a computed column by name, or a
contextual query by its built-in UUID. Each entry is `{ visible?, order?,
display?, sorting? }`, with 0020's and 0023's values.

**Schema:** `visible` becomes nullable, with null meaning "the app's", which
is visible unless a built-in hides the field. This is needed because the
built-ins hide fields (`track.id`, `file.hash`, …), and a row made only to
move a field mustn't un-hide it. DuckDB won't alter an indexed table, so the
migration drops `field_key` around the change and recreates it, as 0021 did
for `preset_single_default`.

**Display and sorting:** null means "the app's", which is the built-in if
there is one and otherwise generated (`customizedSpec`). `""` keeps its
current meaning (show the key). *Reset* on a field with a built-in goes back
to the built-in.

**Order is all or nothing per table,** with the same materialize-on-first-
arrange rule as §4.1, applied in `fieldMoveOrders` and `appendFieldOrders`.
`appendFieldOrders` already gives an explicit key to a newly added contextual
query, so on an unarranged table it materializes the built-in orders first.

**Reset arrangement:** a *Reset arrangement* item in the record editor's
actions menu (`RecordEditorPanel`, beside *Show hidden fields*) and in the
Data structure page's field list menu (`FieldNodes`, likewise). It nulls the
`order` of every field of the table, and is shown only while the table is
arranged. Visibility, display and sorting are untouched.

### 4.3 Contextual queries (`metadata.contextual_query`)

**Built-in:** `BUILT_IN_CONTEXTUAL_QUERIES`: `{ id, table, name, definition }`
with 0020's three. Their field metadata is in §4.2.

**Override:** a row with the built-in's id, where `name` and `query` are null
for "the app's". `query` is already nullable. `name` is `not null` (0019), so
it needs dropping. If DuckDB refuses that on the keyed table, fall back to
always writing the name into the override: it's a label, so freezing it on
first customization is acceptable. For a row that isn't a built-in, a null
`query` keeps its current meaning (an unwritten query), exactly as
`expression` does on a user's computed column.

**No removal.** As with built-in computed columns, a built-in contextual
query can't be deleted. The user hides its field, which the record editor
already supports. Its menu offers *Hide* and *Reset to default*, not
*Delete*. Renaming is allowed: fields refer to the query by id, so the name
is only a label.

Contextual queries are read by raw SQL and written by `dml`
(`api/contextualQuery.ts`), so this is a frontend change plus one `ALTER`.

### 4.4 Presets: read-only built-ins, customized by copying

This is the kind that motivated the spec.

**Built-in:** `BUILT_IN_PRESETS`: `{ id, name, baseTable, section,
definition, filterStrategy, isDefault }`, with 0020's 29 and 0023's 4. The
ids are keys like `builtin:album/display/basic`. The slug is fixed, but
`name` is only a label, so a release can rename a preset freely.

**Referenced like any preset.** A query refers to a built-in by its id, in
the slots it already uses (`{preset: id}`, `filter.presets`). Every path
that resolves, checks, toggles or tracks a preset id works unchanged against
the effective list: `presetFragment`, the options menu's radios and
checkboxes, `presetUsers`, `withoutPresets`. A `builtin:` id can never
collide with a user preset's UUID.

**Read-only.** A built-in can't be renamed, edited or deleted, and it can't
be hidden. It's always listed:

- **Options menu** (`SectionOptionsMenu`): under the existing *Built-in
  presets* heading, after Shuffle where Shuffle applies. They're radios for
  sort and display, and checkboxes for filter, exactly like the user's
  presets under *User-defined presets*. The heading shows whenever the table
  and section have any built-in.
- **Query toolbar:** a section using a built-in shows a `BuiltinPresetRow`,
  as Shuffle does. Expanding it shows the definition in a read-only editor,
  so the user can see what it does.
- **Data structure page:** each table's section lists its built-ins first,
  marked *Built-in*, read-only, with the actions below.

**Edit a copy.** This is how a built-in becomes the user's. It's a labeled
button on the toolbar's `BuiltinPresetRow` (where *Reshuffle* sits on
Shuffle's), and an action on the built-in's row on the Data structure page.
It:

1. makes an unsaved preset (`s.unsavedPresets`, as *Duplicate* and *Add new*
   do) with the built-in's table, section, definition and filter strategy,
   named `<name> copy`, as *Duplicate* names one;
2. on the toolbar, swaps the section to the copy (for a filter, swaps the
   copy in for the built-in in `filter.presets`), and opens the copy's
   editor, focused in its definition;
3. if the built-in is the table's default for that section, makes the copy
   the default in its place (see below). Customizing the default display is
   then one gesture, and new queries pick it up.

From then on, the copy is an ordinary preset: it saves, autosaves, renames
and deletes as today. Other saved queries that use the built-in keep using
it, because the copy changes only the page it was made from. Shuffle and
Playlist order offer no *Edit a copy*, since they aren't text to edit.

**Defaults.** A built-in's `isDefault` is in code, and the user can change
which preset is the default (*Make default* / *Remove default*), built-in or
not. A built-in can't hold that choice itself, so it goes in one small table:

```sql
create table app.built_in_preset_default (
  id text primary key,       -- a built-in preset's id
  is_default boolean not null
);
```

- Effective `isDefault` for a built-in is its row here, else the code's.
- Making a preset the default writes `is_default = false` rows for every
  built-in that's effectively the default for that table and section. It
  does this in the same request as the change, and the server's
  `displace_default` keeps handling user presets. Filter defaults combine and
  never displace one another, as today.
- If a sort or display still has two effective defaults (a library whose
  own defaults predate the built-ins, §5), **the user's own preset wins** over
  a built-in. This is a read rule, so no write is needed.
- `definitionForBase` reads the effective list, so a new query gets the
  effective defaults, built-in or not.

The new table goes into `LOCKED_TABLES` (and `ENTITY_NAMES`, if `app` tables
are listed there) in the same change, and gets its RPCs through `gen-api`.
`app.preset` itself doesn't change.

**Retiring a built-in.** A release that drops a built-in preset keeps it in
`BUILT_IN_PRESETS`, marked `retired: true`, rather than deleting it. A
retired preset isn't listed and isn't a default, but a query that uses it
still resolves it and shows its `BuiltinPresetRow`, with *Edit a copy*.
Deleting the entry would leave those queries with "a preset that no longer
exists".

### 4.5 Saved queries (`app.query`, `app.source`)

Saved queries are the user's documents, not settings. They have folders,
positions, names and play history, and the user moves and deletes them. A
"built-in source" would gain nothing, because what a release would change
about them is what they *show*, and they show it through presets they name
by id. With §4.4 those presets are built-ins, so changes reach the saved
queries without touching them.

So these three stay seeded, but **as a new library's first write, not as a
migration**:

- `backend/src/new_library.rs` holds `seed_new_library(conn)`, which inserts
  the three queries and sources 0020 inserts. Each one names its table's
  built-in default sort and display (`builtin:track/sort/…`).
- `db::get_db` calls it in its own transaction after the migrations, **only
  when the database it opened was at version 0**: a file it has just created.
  An existing library never gets it. `migrate_through` (tests) doesn't call
  it.
- A Vitest test reads `new_library.rs` as text (`?raw`) and checks that every
  `builtin:` id in it is a built-in sort or display preset of the right
  table.

This also ends the hand-bump of `meta.version` that skipping 0020 takes
today.

## 5. Existing libraries

**Libraries that ran 0020: none to handle.** Effectively none exist.
The sample DB and the E2E template are regenerated from scratch, and the
library Sean uses daily skipped it. Nothing strips 0020's rows, and a library
that has them keeps them as its own. Its presets show twice: the user's
copies under *User-defined presets*, and the built-ins.

**0020 and 0023 become empty.** Each becomes a comment saying what it used to
do and where that went (this spec), so the version still advances. A library
below version 20 runs it as a no-op. One at 20 or above never runs it again,
so editing it in place is safe.

**A library that predates the built-ins** (Sean's) gets them as computed
columns arrived: they appear alongside the user's own customizations, with
no migration to reconcile them.

- **Tables and fields:** where the user's rows set something, they win. A
  table list or a table whose fields the user arranged keeps its arrangement
  under the all-or-nothing rule. Only fields with no row of their own pick up
  a built-in's visibility or embed display. *Reset arrangement* is there if
  the user would rather take the app's.
- **Presets:** the built-ins appear under *Built-in presets*. The user's own
  defaults keep winning (§4.4), so no query changes what it opens with.
- **Contextual queries:** the three built-ins appear as fields, and the user
  hides the ones they don't want.
- **0023 did run on it,** because it was conflict-tolerant. Its four
  ignored-album presets are now ordinary user presets beside the four
  built-ins of the same names, and its table and field rows are ordinary
  overrides. Delete the four presets by hand, once.

## 6. The motivating change, under this model

> Add the album's duration to the default album display.

Today, this needs a migration that updates the seeded `app.preset` row where
its definition is still as seeded, and does nothing for anyone who changed it.

After this spec, add `$duration @{…}` to `builtin:album/display/basic` in
`BUILT_IN_PRESETS`. Every query using the built-in, including the seeded
"Albums" saved query and every new album query where it's the default, shows
the column on the next load. A user who made a copy keeps their copy, and
the built-in they copied from sits beside it in the menu, new column
included. No migration is needed.

The same holds for a new built-in preset, field arrangement, picker display
or contextual query: it's a code change.

## 7. Structure-change codemods

`query/structureChange/world.ts` walks stored rows. Under §2.5, a built-in
can't be broken by any DDL the app allows, so built-ins need no dependents.
That covers built-in presets, the code side of every setting, and the
built-in defaults table, which holds no Querydown.

Overrides of settings and copies of presets are rows the user wrote, and
they're dependents already: presets and contextual queries by row, field
display/sorting and table settings by column. An override of a built-in
contextual query gets `builtIn: true` and the *reset* remedy, as computed
columns and comparisons already do.

## 8. Where the code goes

Add `frontend/src/query/builtIns/`, one file per kind:

| File | Holds |
| --- | --- |
| `presets.ts` | `BUILT_IN_PRESETS`, their merge with the user's presets, and the defaults table's rows |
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
migration spells it out. The seeded saved queries' UUIDs are now spelled out
in `new_library.rs`, so `fixed_ids` reads that file too. The E2E template's
`INPUTS` (`support/template.ts`) gains `backend/src/new_library.rs`.

## 9. Testing

**Vitest:**

- **Every built-in compiles** (presets, field display/sorting, picker
  text, contextual queries) under the built-in prelude against the app's
  migrated schema. This is the check 0020's authoring did by hand with a Bun
  probe.
- **Every built-in names only locked things** (§2.5): `analyze({dependencies})`
  over each, and each dependency must be in `LOCKED_TABLES` or be a built-in
  computed column or comparison.
- **Ids:** every built-in id is unique, presets match
  `builtin:<table>/<section>/<slug>` for their own table and section, and
  no retired preset is a default.
- **Merges:** null-means-app's and per-column overrides for settings,
  the all-or-nothing order with materialize-on-first-arrange, *Reset
  arrangement*, the effective preset list, and the defaults with their
  tie-break.
- **Store:** *Edit a copy* from a toolbar section (sort, display, filter):
  the copy is unsaved, the section points at it, it takes over a built-in
  default, and the built-in is still listed.
- **Seed ids:** the saved-query seed names built-in default presets (§4.5).

**`cargo test -p backend`:**

- `a_new_library_starts_with_the_apps_defaults` becomes "a new library is
  seeded with its saved queries and nothing else". `get_db` on a fresh
  directory gives three sources and no metadata or preset rows, and on an
  existing library it adds none.
- The built-in defaults table: set and list, and its place in
  `LOCKED_TABLES` (`the_locked_list_is_what_the_migrations_create`).
- `setup()` in `rpc.rs` and `dml.rs` no longer needs to delete seeded rows.
  Remove those deletions once nothing seeds them.

**E2E:**

- `firstRun.spec.ts` should pass unchanged, which checks that a new library
  looks the same. Update its header comment.
- One new journey in `query.spec.ts`: on the seeded "Albums" query, open the
  display's built-in, *Edit a copy*, add a column, and wait for the save.
  Reload, and check that the page uses the copy, the menu lists both, and a
  new album query opens with the copy as its default.
- One in `structure.spec.ts`: rearrange a table's fields, then *Reset
  arrangement*, reload, and check the built-in order is back.
- Specs that assume a seeded preset by name keep working. The names are the
  same, though a few now sit under *Built-in presets*, so a role-and-name
  lookup scoped to the user's heading needs widening.

**Visual:** harness stories that show the options menu, the Data structure
page's presets or a form for an app table will now include built-ins. Expect
baseline churn in those stories, and check each diff is just that. Add a
story for a toolbar section using a built-in preset (`BuiltinPresetRow` with
*Edit a copy*), light and dark.

## 10. Decisions

Settled in review:

- **Libraries that ran 0020 aren't handled** (§5).
- **Built-ins appear on libraries that predate them**, with no reconciling
  migration (§5).
- **No "the app's default changed since you customized this" notice.** It's
  not worth the complexity now. Presets sidestep it anyway: the built-in
  stays listed beside the copy.
- ***Reset arrangement* is in** (§4.1, §4.2).
- **Presets are customized by copying, not overriding,** and built-ins
  can't be hidden (§4.4).

Made here, worth a second look:

- ***Edit a copy* of a default built-in makes the copy the default.** The
  alternative is to leave the built-in as the default, as *Duplicate* does,
  and have the user make the copy the default as a second step.
- **The defaults table** (§4.4) lets a built-in be made default or not.
  Without it, a user could only make a built-in stop being the default by
  making a preset of their own the default, and could never make a built-in
  that isn't the default (album "year") into one without copying it.

## 11. Phases

Each phase moves one kind to code, removes that kind's inserts from 0020 and
0023, and leaves a new library looking the same.

1. **Presets** (§4.4): `BUILT_IN_PRESETS`, the effective list, the options
   menu and toolbar rows, *Edit a copy*, the defaults table, and the Data
   structure page. The saved queries in 0020 switch to naming the `builtin:`
   ids, until phase 5 moves them. This unblocks the album display change, so
   it goes first, alone.
2. **Field metadata** (§4.2): nullable `visible`, the built-in map,
   all-or-nothing order, *Reset arrangement*.
3. **Table settings** (§4.1): built-in order and picker text, all-or-nothing
   order, *Reset arrangement*.
4. **Contextual queries** (§4.3).
5. **Saved queries** (§4.5): `seed_new_library`, and 0020 and 0023 become
   empty. Update the comments that describe 0020 as the source of defaults
   (`firstRun.spec.ts`, `rpc.rs`, `dml.rs`, `stable_ids.py`).

Phases 2–4 can share a migration if they land together.
