// The app's own settings for its tables as a whole: where each sits in a list
// of tables, and what the record picker on it opens with. See
// specs/2026-12-built-in-defaults (§4.1). Each table's text search and linked
// record comparison are the app's too, but they go into the prelude, and live
// beside it (`BUILT_IN_TABLE_QUERYDOWN`, `query/tableSettings.ts`).
//
// The user's rows of `metadata."table"` override these a column at a time, a
// null column meaning "the app's", so a release that changes one reaches
// everyone who hasn't set it themselves. The order is the exception: it's all
// or nothing. Once any of the user's rows holds a sort key, the user's keys
// are the order and the ones here are set aside, so a release can't reshuffle
// tables the user placed. The first move on a list not yet arranged writes
// every table's key as it's shown (`materializeTableOrders`).
//
// Every built-in names only what the app locks (`LOCKED_TABLES`), its own
// computed columns, and Querydown's functions, so no structure change the app
// allows can break one. A test holds them to that.

import {
  NO_TABLE_SETTINGS,
  tablesArranged,
  type PickerSetting,
  type TableSettings,
  type TableSettingsByTable,
} from "../tableSettings";

/** What the app sets about one of its tables. Anything left out is the app's
 * general default: placed after the tables that have a key, in name order, and
 * a record picker generated from the schema (`recordPickerDefaults`). */
export interface BuiltInTable {
  order?: number;
  /** Querydown for the sorting section of the record picker on the table. */
  recordPickerSorting?: string;
  /** Querydown for its display section. */
  recordPickerDisplay?: string;
}

/** Every one of the app's tables, as migrations 0020 and 0023 seeded them, in
 * the order they're listed. */
export const BUILT_IN_TABLES: Readonly<Record<string, BuiltInTable>> = {
  track: {
    order: -1,
    recordPickerSorting: String.raw`\\play_count \d \\id`,
    recordPickerDisplay: String.raw`$title
$main_artists @{color:light}`,
  },
  artist: {
    order: 0,
    recordPickerSorting: String.raw`\\track_count \d \\id`,
    recordPickerDisplay: String.raw`$name
$#track @{suffix:[' track' ' tracks'] size:small color:light width:55 align:right}`,
  },
  album: {
    order: 0.5,
    recordPickerSorting: String.raw`\\#play \d \\title \\id`,
    recordPickerDisplay: String.raw`$title
$year @{width:30 color:light size:small}
$main_artists @{color:light width:[100 200]}`,
  },
  credit: { order: 5 },
  role: {
    order: 5.25,
    recordPickerSorting: String.raw`\\#credit \d \\id`,
    recordPickerDisplay: String.raw`$name
$#credit @{size:small color:light suffix:[' credit' ' credits'] width:55 align:right}`,
  },
  tag: {
    order: 5.5,
    recordPickerSorting: String.raw`\\#track_tag \d \\id`,
    recordPickerDisplay: String.raw`$name
$#track_tag @{size:small color:light suffix:[' track' ' tracks'] width:55 align:right}`,
  },
  track_tag: { order: 5.75 },
  file: { order: 6 },
  play: { order: 7 },
  rating: { order: 7.5 },
  ignored_album: { order: 8.5 },
  artist_ignored_album: { order: 9.5 },
};

/** What the app sets about `table`, if anything. */
export const builtInTable = (table: string): BuiltInTable | undefined =>
  Object.hasOwn(BUILT_IN_TABLES, table) ? BUILT_IN_TABLES[table] : undefined;

/** The app's Querydown for one part of the record picker on `table`, or null
 * where it has none, and the picker's is generated. */
export const builtInPickerSetting = (
  table: string,
  setting: PickerSetting,
): string | null => builtInTable(table)?.[setting] ?? null;

/** What's said of the record picker on `table`: the app's ("builtIn"), or the
 * app's set aside for the user's own ("customized"), or the user's where the
 * app has none of its own ("customized" too), or generated, with neither. */
export function pickerOrigin(
  table: string,
  row: TableSettings | undefined,
): "builtIn" | "customized" | "generated" {
  if (row?.recordPickerSorting != null || row?.recordPickerDisplay != null) {
    return "customized";
  }
  const app = builtInTable(table);
  return app?.recordPickerSorting !== undefined ||
    app?.recordPickerDisplay !== undefined
    ? "builtIn"
    : "generated";
}

/** `table`'s settings as they're in force: the user's `row` over the app's
 * built-in, a column at a time, a null column being the app's; and the order,
 * the user's key if they've arranged the tables (`arranged`), else the app's.
 *
 * The prelude settings pass through as the user's: what's in force for those
 * is decided where the prelude is built (`effectiveSetting`), where a blank
 * one is the app's too. */
function mergeTable(
  table: string,
  row: TableSettings | undefined,
  arranged: boolean,
): TableSettings {
  const app = builtInTable(table);
  if (app === undefined && row === undefined) return NO_TABLE_SETTINGS;
  return {
    visible: row?.visible ?? true,
    order: arranged ? (row?.order ?? null) : (app?.order ?? null),
    defaultTextSearch: row?.defaultTextSearch ?? null,
    linkedRecordComparison: row?.linkedRecordComparison ?? null,
    recordPickerSorting:
      row?.recordPickerSorting ?? app?.recordPickerSorting ?? null,
    recordPickerDisplay:
      row?.recordPickerDisplay ?? app?.recordPickerDisplay ?? null,
  };
}

// The merges are memoized on the rows they're of, so that a selector over them
// returns the same object until those rows change, and a table whose row
// didn't change keeps its object when another's does. Whether the tables are
// arranged is part of what each table's is of.
const tablesWithoutRows = [
  new Map<string, TableSettings>(),
  new Map<string, TableSettings>(),
] as const;
const tablesByRow = new WeakMap<
  TableSettings,
  { table: string; arranged: boolean; merged: TableSettings }
>();
const allByRows = new WeakMap<TableSettingsByTable, TableSettingsByTable>();

function effectiveTable(
  table: string,
  row: TableSettings | undefined,
  arranged: boolean,
): TableSettings {
  if (row === undefined) {
    const cache = tablesWithoutRows[arranged ? 1 : 0];
    let merged = cache.get(table);
    if (merged === undefined) {
      merged = mergeTable(table, undefined, arranged);
      cache.set(table, merged);
    }
    return merged;
  }
  const cached = tablesByRow.get(row);
  if (cached?.table === table && cached.arranged === arranged) {
    return cached.merged;
  }
  const merged = mergeTable(table, row, arranged);
  tablesByRow.set(row, { table, arranged, merged });
  return merged;
}

/** Every table's settings as they're in force, given the user's rows: the
 * tables the app has built-ins for, and those the user has rows for. A table
 * with neither isn't there, and goes by `NO_TABLE_SETTINGS`. */
export function effectiveTableSettings(
  rows: TableSettingsByTable,
): TableSettingsByTable {
  const cached = allByRows.get(rows);
  if (cached !== undefined) return cached;
  const arranged = tablesArranged(rows);
  const merged: Record<string, TableSettings> = {};
  for (const table of new Set([
    ...Object.keys(BUILT_IN_TABLES),
    ...Object.keys(rows),
  ])) {
    merged[table] = effectiveTable(table, rows[table], arranged);
  }
  allByRows.set(rows, merged);
  return merged;
}
