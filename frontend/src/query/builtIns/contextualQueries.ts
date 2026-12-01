// The app's own contextual queries: the fields of an artist that list their
// albums and their tags, and of an album that lists its tags. See
// specs/2026-12-built-in-defaults (§4.3). Their fields' visibility and order
// are built in beside the rest of the record editor's (`builtIns/fields.ts`),
// which refers to them by id.
//
// A row of `metadata.contextual_query` with one of their ids is the user's
// override of it: its name or its query, each null column meaning "the
// app's", so a release that changes one reaches everyone who hasn't changed
// it themselves. Renaming one or rewriting its query writes the override;
// "Reset to default" deletes it. One can't be removed, only hidden, as a
// built-in computed column can't.
//
// Every built-in names only what the app locks (`LOCKED_TABLES`), its own
// computed columns and comparisons, and Querydown's functions, so no structure
// change the app allows can break one. A test holds them to that.

import {
  DEFAULT_CONTEXTUAL_QUERY_NAME,
  type ContextualQuery,
  type ContextualQueryRow,
} from "../contextualQuery";
import {
  definitionFromStored,
  definitionToStored,
  emptyDefinition,
  type QueryDefinition,
} from "../definition";

/** The ids of the app's contextual queries, which `metadata.field` and the
 * user's overrides refer to. Never changed, never reused. */
export const BUILT_IN_CONTEXTUAL_QUERY_IDS = {
  /** Artist "albums". */
  artistAlbums: "bd2943ee-b7ed-482b-aa1a-5e189764e839",
  /** Artist "tags". */
  artistTags: "276954a9-0032-4786-97cd-d0a9cb297d0b",
  /** Album "tags". */
  albumTags: "c605f7f5-3f69-4a95-94d8-f71fe1ddf374",
} as const;

/** One of the app's contextual queries. */
export interface BuiltInContextualQuery {
  id: string;
  /** The table on whose records it shows. */
  table: string;
  /** Its field's label. */
  name: string;
  /** What it runs, on records of its own base. */
  definition: QueryDefinition;
}

/** A query of `base`'s records, in sections. */
const sections = (
  base: string,
  parts: { filter: string; sort: string; display: string },
): QueryDefinition => ({
  ...emptyDefinition(),
  base,
  filter: { custom: parts.filter, presets: [] },
  sort: { custom: parts.sort },
  display: { custom: parts.display },
});

const Q = BUILT_IN_CONTEXTUAL_QUERY_IDS;

/** Every one of the app's contextual queries, as migration 0020 seeded them. */
export const BUILT_IN_CONTEXTUAL_QUERIES: readonly BuiltInContextualQuery[] = [
  {
    id: Q.artistAlbums,
    table: "artist",
    name: "albums",
    definition: sections("album", {
      filter: String.raw`++#track{++#credit{artist.id:@id}}`,
      sort: String.raw`\\year \d`,
      display: String.raw`$title $year @{width:35 color:light}`,
    }),
  },
  {
    id: Q.artistTags,
    table: "artist",
    name: "tags",
    definition: sections("tag", {
      filter: String.raw`++#track_tag{track{++#credit{artist.id:@id}}}`,
      sort: String.raw`\\#track{++#credit{artist.id:@id}} \d
\\name \\id`,
      display: String.raw`$name
$#track{++#credit{artist.id:@id}} @{size:small color:light width:20 align:right}`,
    }),
  },
  {
    id: Q.albumTags,
    table: "album",
    name: "tags",
    definition: sections("tag", {
      filter: String.raw`++#track_tag{track.album.id:@id}`,
      sort: String.raw`\\#track{album.id:@id} \d
\\name \\id`,
      display: String.raw`$name
$#track{album.id:@id} @{size:small color:light width:20 align:right}`,
    }),
  },
];

const BY_ID = new Map(BUILT_IN_CONTEXTUAL_QUERIES.map((q) => [q.id, q]));

/** The app's contextual query with id `id`, if it's one. */
export const builtInContextualQuery = (
  id: string,
): BuiltInContextualQuery | undefined => BY_ID.get(id);

/** The user's override of built-in `app` as it should be stored: a column
 * that says what the app says is the app's (null). Null when it overrides
 * nothing, and the row should go. */
export function normalizedOverride(
  app: BuiltInContextualQuery,
  row: ContextualQueryRow,
): ContextualQueryRow | null {
  const name = row.name === app.name ? null : row.name;
  const definition =
    row.definition !== null &&
    definitionToStored(row.definition) === definitionToStored(app.definition)
      ? null
      : row.definition;
  if (name === null && definition === null) return null;
  return name === row.name &&
    definition === row.definition &&
    row.tableName === app.table
    ? row
    : { ...row, tableName: app.table, name, definition };
}

/** Built-in `app` as it's in force, given the user's override `row`. */
function mergeBuiltIn(
  app: BuiltInContextualQuery,
  row: ContextualQueryRow | undefined,
): ContextualQuery {
  return {
    id: app.id,
    tableName: app.table,
    name: row?.name ?? app.name,
    definition: row?.definition ?? app.definition,
    builtIn: true,
    customized: row?.name != null || row?.definition != null,
  };
}

/** One of the user's own queries, as it's in force. */
const ownQuery = (row: ContextualQueryRow): ContextualQuery => ({
  id: row.id,
  tableName: row.tableName,
  name: row.name ?? DEFAULT_CONTEXTUAL_QUERY_NAME,
  definition: row.definition ?? definitionFromStored(""),
  builtIn: false,
  customized: false,
});

// The merges are memoized on what they're of, so a selector over them returns
// the same list until the user's rows or the tables change, and a query whose
// row didn't change keeps its object when another's does.
const builtInsWithoutRows = new Map<string, ContextualQuery>();
const queriesByRow = new WeakMap<ContextualQueryRow, ContextualQuery>();
const allByRows = new WeakMap<
  readonly ContextualQueryRow[],
  { tables: readonly { name: string }[]; merged: readonly ContextualQuery[] }
>();

function effectiveQuery(
  app: BuiltInContextualQuery | undefined,
  row: ContextualQueryRow | undefined,
): ContextualQuery {
  if (row === undefined) {
    // Only ever called with one of the two.
    const builtIn = app!;
    let merged = builtInsWithoutRows.get(builtIn.id);
    if (merged === undefined) {
      merged = mergeBuiltIn(builtIn, undefined);
      builtInsWithoutRows.set(builtIn.id, merged);
    }
    return merged;
  }
  let merged = queriesByRow.get(row);
  if (merged === undefined) {
    merged = app ? mergeBuiltIn(app, row) : ownQuery(row);
    queriesByRow.set(row, merged);
  }
  return merged;
}

/** Every contextual query as it's in force, given the user's `rows` and the
 * current schema's `tables`: the app's, each with the user's override applied,
 * then the user's own, in the order of their rows. One of the app's on a
 * table the database lacks is passed over, and its override with it. */
export function effectiveContextualQueries(
  rows: readonly ContextualQueryRow[],
  tables: readonly { name: string }[],
): readonly ContextualQuery[] {
  const cached = allByRows.get(rows);
  if (cached?.tables === tables) return cached.merged;
  const overrides = new Map(
    rows.filter((row) => BY_ID.has(row.id)).map((row) => [row.id, row]),
  );
  const present = new Set(tables.map((t) => t.name));
  const merged = [
    ...BUILT_IN_CONTEXTUAL_QUERIES.filter((app) => present.has(app.table)).map(
      (app) => effectiveQuery(app, overrides.get(app.id)),
    ),
    ...rows
      .filter((row) => !BY_ID.has(row.id))
      .map((row) => effectiveQuery(undefined, row)),
  ];
  allByRows.set(rows, { tables, merged });
  return merged;
}
