// The app's own arrangement of its tables' fields in the record editor: which
// are hidden, the order they're in, and what a linked or related record shows
// and is sorted by. See specs/2026-12-built-in-defaults (§4.2).
//
// The user's rows of `metadata.field` override these a column at a time, a
// null column meaning "the app's" (`FieldOverride`, `query/fieldMetadata.ts`),
// so a release that changes one reaches everyone who hasn't set it themselves.
// The order is the exception: it's all or nothing per table. Once any of the
// user's rows on a table holds a sort key, the user's keys are its order and
// the ones here are set aside, so a release can't reshuffle fields the user
// placed. The first move on a table not yet arranged writes every field's key
// as it's shown (`materializeFieldOrders`).
//
// Every built-in names only what the app locks (`LOCKED_TABLES`), its own
// computed columns and comparisons, and Querydown's functions, so no structure
// change the app allows can break one. A test holds them to that.

import type { FieldRef } from "api-client";
import {
  fieldRefKey,
  isArranged,
  NO_TABLE_METADATA,
  type EmbedSection,
  type FieldMetadata,
  type FieldOverride,
  type MetadataByTable,
  type OverridesByTable,
  type TableMetadata,
  type TableOverrides,
} from "../fieldMetadata";

/** What the app sets about one of its fields. Anything left out is the form's
 * own default: visible, placed after the fields that have a key, and embedded
 * records as the form generates them. */
export interface BuiltInField {
  visible?: boolean;
  order?: number;
  /** Querydown for the display section of the field's embedded records. */
  display?: string;
  /** Querydown for their sorting section. */
  sorting?: string;
}

/** The ids of the app's contextual queries, which `metadata.field` refers to.
 * The queries themselves are still seeded by migration 0020. */
export const BUILT_IN_CONTEXTUAL_QUERY_IDS = {
  /** Artist "albums". */
  artistAlbums: "bd2943ee-b7ed-482b-aa1a-5e189764e839",
  /** Artist "tags". */
  artistTags: "276954a9-0032-4786-97cd-d0a9cb297d0b",
  /** Album "tags". */
  albumTags: "c605f7f5-3f69-4a95-94d8-f71fe1ddf374",
} as const;

const column = (columnName: string): FieldRef => ({ columnName });
const computed = (computedColumn: string): FieldRef => ({ computedColumn });
const link = (relatedTableName: string, fkColumnName: string): FieldRef => ({
  multiLink: { relatedTableName, fkColumnName },
});
const query = (contextualQuery: string): FieldRef => ({ contextualQuery });

const HIDDEN = { visible: false } as const;
const Q = BUILT_IN_CONTEXTUAL_QUERY_IDS;

/** Every table's built-in fields, as migrations 0020 and 0023 seeded them, in
 * the order they're shown. */
export const BUILT_IN_FIELDS: Readonly<
  Record<string, readonly (readonly [FieldRef, BuiltInField])[]>
> = {
  album: [
    [column("id"), { ...HIDDEN, order: 1 }],
    [computed("main_artists"), { order: 1.5 }],
    [column("title"), { order: 2 }],
    [column("year"), { order: 3 }],
    [
      link("track", "album"),
      {
        order: 4,
        display: String.raw`$track_number @{prefix:'#' size:small color:light width:20 align:right}
$title`,
        sorting: String.raw`\\disc_number
\\track_number
\\id`,
      },
    ],
    [computed("duration"), { order: 4.5 }],
    [query(Q.albumTags), { order: 5 }],
    [computed("added"), { order: 6 }],
    [computed("first_play"), { order: 7 }],
    [computed("last_play"), { order: 8 }],
    [computed("play_count"), { order: 9 }],
    [computed("track_count"), { ...HIDDEN, order: 10 }],
    [computed("avg_rating"), { order: 11 }],
  ],
  artist: [
    [column("id"), { ...HIDDEN, order: 1 }],
    [column("name"), { order: 2 }],
    [
      link("credit", "artist"),
      {
        order: 3,
        display: String.raw`$track.title
$role.name @{size:small align:right color:light width:[30 100]}`,
      },
    ],
    [query(Q.artistAlbums), { order: 4 }],
    [computed("added"), { order: 5 }],
    [computed("first_play"), { order: 6 }],
    [computed("last_play"), { order: 7 }],
    [computed("play_count"), { order: 8 }],
    [computed("album_count"), { ...HIDDEN, order: 9 }],
    [computed("track_count"), { ...HIDDEN, order: 10 }],
    [computed("avg_rating"), { order: 11 }],
    [query(Q.artistTags), { order: 12 }],
  ],
  credit: [[column("track"), { display: String.raw`$title` }]],
  file: [
    [column("id"), HIDDEN],
    [column("hash"), HIDDEN],
    [column("mtime"), HIDDEN],
  ],
  ignored_album: [[column("id"), HIDDEN]],
  play: [[column("track"), { display: String.raw`$title` }]],
  rating: [[column("id"), HIDDEN]],
  role: [
    [column("id"), HIDDEN],
    [
      link("credit", "role"),
      { display: String.raw`$artist.name $track.title` },
    ],
  ],
  tag: [
    [column("id"), { ...HIDDEN, order: 1 }],
    [column("name"), { order: 2 }],
    [computed("track_count"), { order: 2.5 }],
    [
      link("track_tag", "tag"),
      {
        order: 3,
        display: String.raw`$track.title
$track.main_artists @{size:small color:light}`,
        sorting: String.raw`\\track.play_count \d
\\track.last_play \d
\\track.id`,
      },
    ],
  ],
  track: [
    [column("id"), { ...HIDDEN, order: 1 }],
    [column("title"), { order: 2 }],
    [computed("main_artists"), { order: 3 }],
    [
      link("credit", "track"),
      {
        order: 4,
        display: String.raw`$artist.name
$role.name @{color:light size:small width:60}`,
      },
    ],
    [column("start_position"), { ...HIDDEN, order: 5 }],
    [column("end_position"), { ...HIDDEN, order: 6 }],
    [column("album"), { order: 7, display: String.raw`$title` }],
    [computed("year"), { order: 8 }],
    [computed("duration"), { order: 9 }],
    [
      column("rating"),
      { order: 10, display: String.raw`$value $symbol $description` },
    ],
    [computed("added"), { order: 11 }],
    [computed("last_play"), { order: 12 }],
    [computed("play_count"), { ...HIDDEN, order: 13 }],
    [link("play", "track"), { order: 14 }],
    [column("disc_number"), { order: 15 }],
    [column("track_number"), { order: 16 }],
    [computed("tags"), { order: 17 }],
    [
      link("track_tag", "track"),
      { order: 18, sorting: String.raw`\\tag.#track \d` },
    ],
    [
      column("file"),
      { order: 19, display: String.raw`$path @{truncate:start}` },
    ],
    [computed("first_play"), { ...HIDDEN, order: 21 }],
    [computed("artists"), { ...HIDDEN, order: 22 }],
  ],
  track_tag: [[column("track"), { display: String.raw`$title` }]],
};

/** {@link BUILT_IN_FIELDS}, keyed by table and then by {@link fieldRefKey}. */
export const BUILT_IN_FIELD_METADATA: Readonly<
  Record<string, Readonly<Record<string, BuiltInField>>>
> = Object.fromEntries(
  Object.entries(BUILT_IN_FIELDS).map(([table, fields]) => [
    table,
    Object.fromEntries(
      fields.map(([field, metadata]) => [fieldRefKey(field), metadata]),
    ),
  ]),
);

/** What the app sets about `field` of `table`, if anything. */
export const builtInField = (
  table: string,
  field: FieldRef,
): BuiltInField | undefined =>
  BUILT_IN_FIELD_METADATA[table]?.[fieldRefKey(field)];

/** The app's Querydown for one part of a field's embedded records, or null
 * where it has none, and the form generates them. */
export const builtInFieldQuerydown = (
  table: string,
  field: FieldRef,
  section: EmbedSection,
): string | null => builtInField(table, field)?.[section] ?? null;

/** What's said of a field's embedded records: the app's ("builtIn"), or the
 * app's set aside for the user's own ("customized"). Null where the app has
 * nothing of its own for them, whatever the user wrote: theirs, as their
 * computed columns are. */
export function embedOrigin(
  table: string,
  field: FieldRef,
  row: FieldOverride | undefined,
): "builtIn" | "customized" | null {
  const builtIn = builtInField(table, field);
  if (builtIn?.display === undefined && builtIn?.sorting === undefined) {
    return null;
  }
  return row?.display != null || row?.sorting != null
    ? "customized"
    : "builtIn";
}

/** `table`'s fields as they're in force: each of the user's `rows` over the
 * app's built-in, a column at a time, a null column being the app's; and the
 * order, the user's keys if they've arranged the table (`isArranged`), else
 * the app's. */
function mergeTable(
  table: string,
  rows: TableOverrides | undefined,
): TableMetadata {
  const builtIns = BUILT_IN_FIELD_METADATA[table];
  if (builtIns === undefined && rows === undefined) return NO_TABLE_METADATA;
  const arranged = isArranged(rows);
  const merged: Record<string, FieldMetadata> = {};
  for (const key of new Set([
    ...Object.keys(builtIns ?? {}),
    ...Object.keys(rows ?? {}),
  ])) {
    const [app, own] = [builtIns?.[key], rows?.[key]];
    merged[key] = {
      visible: own?.visible ?? app?.visible ?? true,
      order: arranged ? (own?.order ?? null) : (app?.order ?? null),
      display: own?.display ?? app?.display ?? null,
      sorting: own?.sorting ?? app?.sorting ?? null,
    };
  }
  return merged;
}

// The merges are memoized on the rows they're of, so that a selector over them
// returns the same object until those rows change — and a table whose rows
// didn't change keeps its object when another's do, which is how
// `embedChanges` passes it over.
const tablesWithoutRows = new Map<string, TableMetadata>();
const tablesByRows = new WeakMap<
  TableOverrides,
  { table: string; merged: TableMetadata }
>();
const allByRows = new WeakMap<OverridesByTable, MetadataByTable>();

/** `table`'s fields as they're in force, given the user's `rows` for it. */
export function effectiveTableMetadata(
  table: string,
  rows: TableOverrides | undefined,
): TableMetadata {
  if (rows === undefined) {
    let merged = tablesWithoutRows.get(table);
    if (merged === undefined) {
      merged = mergeTable(table, undefined);
      tablesWithoutRows.set(table, merged);
    }
    return merged;
  }
  const cached = tablesByRows.get(rows);
  if (cached?.table === table) return cached.merged;
  const merged = mergeTable(table, rows);
  tablesByRows.set(rows, { table, merged });
  return merged;
}

/** Every table's fields as they're in force, given every table's rows of the
 * user's: the tables the app has built-ins for, and those the user has rows
 * for. */
export function effectiveFieldMetadata(
  rows: OverridesByTable,
): MetadataByTable {
  const cached = allByRows.get(rows);
  if (cached !== undefined) return cached;
  const merged: Record<string, TableMetadata> = {};
  for (const table of new Set([
    ...Object.keys(BUILT_IN_FIELD_METADATA),
    ...Object.keys(rows),
  ])) {
    merged[table] = effectiveTableMetadata(table, rows[table]);
  }
  allByRows.set(rows, merged);
  return merged;
}
