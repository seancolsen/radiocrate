# Keeping saved Querydown working through structural changes

**Status:** implemented · **Drafted:** 2026-12-01 · Querydown pin `7ac909d`

The user can rename and delete tables, columns, computed columns and custom
comparisons from the Data structure page and the record editor. Saved
Querydown names these things. Before this change, a rename or delete broke
whatever named them, and the user found out when a query failed.

Querydown can now analyze code and modify it: rename what code refers to, or
take out what refers to something that's going (`docs/code-mods.md` in the
Querydown repo). RadioCrate uses that to:

1. **check** every piece of stored Querydown before a rename or delete, and
   show the user what will be updated, what will break, and what nothing uses;
2. let the user **remove what would break**, and check what removing *that*
   affects, recursively, in a tree;
3. **write** the rewritten Querydown in the same transaction as the change.

## 1. Vocabulary

- A **change** renames or removes one **target**: a table, a column, a
  computed column, or a custom comparison. This is the change the user asked
  for (the *primary* change).
- A **dependent** is a stored record holding Querydown that may refer to a
  target. It has one or more **pieces**: Querydown code of one kind (a whole
  query, definitions, or a conditions / sorting / display section with its
  base table).
- An **outcome** is what a change does to a dependent:
  - **unchanged**: no piece refers to the target;
  - **updated**: the codemod rewrote at least one piece, and the result compiles;
  - **broken**: the codemod can't adapt a piece (Querydown's `modification`
    error), or the dependent is a definition the change leaves empty, or its
    base table is the table being deleted;
  - **already broken**: a piece doesn't compile now, so it can't be checked
    (it's left as it is).

## 2. The dependents

| Dependent | Pieces | Remedy when broken |
| -- | -- | -- |
| Saved query, builder mode | own filter text (Querydown strategy only), sort, display, as sections of `base` | delete the query |
| Saved query, full mode | the whole query | delete the query |
| Open page that isn't saved (never saved, or edits not yet written) | as a saved query or playlist | none: it's the user's draft, left broken |
| Playlist | filter, sort, display, as sections of `track` | clear the broken section |
| Query preset | its definition, as its section of `base_table` | delete the preset (pages using it lose the reference) |
| Computed column (the user's) | `#t.name = expr`, as definitions | remove it (a target itself: recursive) |
| Built-in computed column override | as above | reset to the app's expression |
| Custom comparison (the user's) | `#t.name:@v = expr`, as definitions | remove it (recursive) |
| Built-in comparison override | as above | reset to the app's condition |
| Table setting (text search, linked record comparison) | `#t.member:@v = expr`, as definitions | reset to the default |
| Table setting (record picker sort / display) | a section of the table | reset to the default |
| Related-record field's sort / display (`metadata.field`) | sections of the related table | reset to the default |
| Contextual query | its sections on its base, with `@id` defined | delete the contextual query |
| The user's Querydown prelude | definitions | none: left broken |

A prelude-resident dependent (computed column, comparison, table setting) is
analyzed with the whole prelude *except itself* as its prelude. Everything else
is analyzed with the whole prelude: the generated definitions, then the user's.

What a basic-text filter holds isn't Querydown the user wrote (it's turned
into search terms when compiled), so it isn't checked.

Records that belong to a dropped table (its computed columns, comparisons,
settings, contextual queries, field settings) are dropped with it by the
server, so they aren't dependents; the review lists them as going with it.

## 3. How a plan is worked out

Querydown cascades through the prelude: a modification of code with a prelude
assumes the same modification of the prelude, so code that uses a computed
column whose definition goes loses its uses of that column too. Two
consequences:

- Every analysis runs against the schema **as it is now**. A plan never needs
  the schema after a change, because the primary change is applied last and
  everything before it (removing computed columns and comparisons, deleting
  records) leaves the catalog alone.
- The planner simulates the plan step by step, and the tree is the record of
  that simulation:

```
process(change, world):
  outcomes = analyze change against every dependent in world
  for each broken dependent the user ticked to remove, in order:
    if it's a computed column or comparison:
      (child, world) = process(remove it, world)      # deepest first
    else:
      child = a deletion / reset; world = world without it
  if anything was removed: outcomes = analyze change again, in the new world
  world = world with the change's rewrites applied
  return (node(change, outcomes, children), world)
```

Each step's analysis happens in a world where everything ticked beneath it has
already gone, so a record shows up once, under the step that changes it. A
broken dependent's line is kept from the first analysis, so its checkbox
doesn't disappear when ticked.

Ticks default to off: nothing is deleted that the user didn't choose.

**Speed.** Every analyzer call processes its prelude again, and the app's
prelude of about 50 definitions makes a `modify` take about 60 ms (1 ms with
none). Most pieces don't refer to the target, so the planner only modifies
those that may (`analysis.ts`):

1. A word test rules out a piece that can't name the target: a computed
   column, a comparison, or a column that neither links nor is a key is only
   ever used by name. A table is never ruled out by words, since a path passes
   through a join table without naming it.
2. Querydown's dependency analysis (`analyze` with `dependencies`), cached per
   piece and prelude, decides the rest.
3. Each piece gets only the part of the generated prelude its words can
   reach.

The work runs in slices that give the page its thread back (`warmPlanCache`),
with progress in the review. Tests plan every test world with and without the
prefilter and expect the same plan.

## 4. Writing it

The `ddl` RPC takes `rewrites` beside its `operations`, all in one
transaction. Rewrites come first (they name things as they were), then the
operations (whose carry-along renames move the rewritten rows). New operations
rename and drop computed columns and custom comparisons, so those changes go
through the same request. A rewrite that matches no row fails the request.

What goes in a builder query's `base` isn't Querydown text, so a table rename
renames it in the frontend's rewrite.

## 5. After the change

- The store takes the rewritten records directly: presets, playlists, computed
  columns, comparisons, settings, contextual queries, the prelude, and every
  open page's definition.
- Open pages show their new definitions but **don't run**. Their results are
  marked out of date, as a change from another device marks them.
- An open page's undo history still holds definitions from before the change.

## 6. Details settled while building it

- **One broken piece breaks the whole dependent.** Its other pieces aren't
  rewritten unless its remedy is ticked. A reset or a cleared section takes
  only the broken pieces, and the rest are rewritten in the next analysis.
- **"Already broken" is per piece.** A piece that doesn't compile now is left
  as it is, and the dependent's other pieces are still rewritten.
- **Deleting a preset** strips its id from the queries, playlists and
  contextual queries that use it. Before this, a deleted preset left them
  pointing at nothing, and `assemble` threw. Those records are its node's
  lines ("stops using it").
- **Analysis repeats until it settles.** After a remedy runs, its step is
  analyzed again until no new ticked broken dependent appears. A record being
  removed is left out of the steps beneath it, so a computed column whose
  removal breaks itself can't recurse forever.
- **A table rename** finds the rewritten definition's head under the new name,
  even when the new name is written in backticks.
- **A scalar link field whose target table is dropped** is broken, with a
  reset as its remedy. The server drops the relationship but keeps the
  field's row.
- **The app's own defaults** (a built-in computed column, setting or
  comparison that hasn't been customized) aren't dependents, since there's no
  stored row to rewrite. They name the app's locked tables and columns, which
  can't be renamed or dropped.

## 7. What's left out

- Prelude definitions as *targets* (constants, functions, user-defined
  tables): the prelude has no structure to offer them from.
- Query pages open in other browsers: they keep their old text until reloaded.
- An open page's undo history: undoing past the change brings back the old
  names.
- Contextual queries in full mode have no sections, so they aren't checked.
- Unsaved presets (made on a page, never saved) aren't checked.
- A section that a removal empties is written as empty text, which means
  "none", not "the default". A related-record field whose only sort was the
  dropped column then has no sort of its own.
- Querydown's own limits (`docs/code-mods.md`, "What's missing"): constants
  and functions in the user's prelude that name a column aren't followed, and
  code that uses one refuses the modification.
