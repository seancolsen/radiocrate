// What an embedded record shows, and the Querydown that fetches it.
//
// An embedded record is a preview of one row — the record behind a scalar linked
// record field, or each of the records under a multi-record field — and its whole
// job is to let the user recognize that record at a glance. Which columns do that
// is derived from the schema alone, by the points-based heuristic the spec lays
// out ("Loading data to render embedded records"), until the user writes Querydown
// of their own for a field (`customizedSpec`).
//
// The heuristic, in one paragraph: assemble the candidate result-column paths for
// the target table (its own non-foreign-key columns, plus one level of recursion
// through each foreign key that isn't the contextual filter), score each on four
// axes — hops, nullability, uniqueness, type — and display the (up to two)
// columns tied for the top score. The sort section reuses those columns, led by
// `order` when the table has one and trailed by the record's key so the order is
// stable across refreshes.
//
// Pure: schema in, Querydown out. The reactive side (when a preview is fetched,
// where its cells land) lives in `components/record/formModel.ts`.

import { APP_TABLES } from "./appTables";
import { builtInPickerSetting } from "./builtIns/tables";
import { identifyingColumns, schemaLinks, type SchemaTable } from "./schema";
import { builtInRecordDisplay } from "./tableSettings";
import {
  keyConditions,
  linkConditions,
  valueTypeOf,
  type MultiRecordField,
  type RecordKey,
  type RecordQuery,
} from "./recordForm";

/** The generated Querydown for previewing records of one table. */
export interface EmbedSpec {
  /** The display section in pieces, joined with spaces to make it. As generated,
   * one expression per preview column, e.g. `["$artist.name"]`; as the user wrote
   * it, the one piece, holding however many columns it asks for. Empty when there's
   * nothing to show — the caller falls back to the record's key, which always
   * identifies it, if drily. */
  display: readonly string[];
  /** The sorting section, e.g. `"\\order \\artist.name \\artist"`; empty when
   * there is nothing to sort by. */
  sort: string;
}

/** One candidate result column: where it is, what it scored, and whether it's
 * temporal (which sorts descending — most recent first). */
interface Candidate {
  /** The path from the target table, e.g. `"role"` or `"artist.name"`. */
  path: string;
  points: number;
  temporal: boolean;
}

/** The type axis: text-like columns read well in a preview, opaque UUIDs read
 * badly. `valueTypeOf` classifies a user-defined ENUM as "other" (introspection
 * reports it under the enum's own name), so DuckDB's inline `ENUM(...)` spelling
 * is caught here separately. */
function typePoints(type: string | undefined): number {
  if ((type ?? "").trim().toUpperCase().startsWith("ENUM")) return 1;
  switch (valueTypeOf(type)) {
    case "text":
      return 1;
    case "uuid":
      return -1;
    default:
      return 0;
  }
}

function isTemporal(type: string | undefined): boolean {
  return valueTypeOf(type) === "timestamp";
}

/** Whether a column counts as unique in the query's context: it has a
 * single-column unique constraint, or it shares a two-column one with the
 * contextual filter column — `credit (track, "order")` makes `order` unique *within*
 * one track, which is exactly the context a preview of that track's credits is
 * shown in. */
function isUnique(
  table: SchemaTable,
  column: string,
  contextColumn: string | undefined,
): boolean {
  return table.uniqueConstraints.some((constraint) => {
    if (constraint.length === 1) return constraint[0] === column;
    if (constraint.length !== 2) return false;
    return (
      constraint.includes(column) &&
      contextColumn !== undefined &&
      constraint.includes(contextColumn)
    );
  });
}

/** Scores one column on the spec's four axes. `direct` is whether it lives in
 * the target table itself rather than being reached through a foreign key;
 * `contextColumn` only ever names a column of the target table, so it plays no
 * part in scoring a transitive one. */
function score(
  table: SchemaTable,
  columnName: string,
  direct: boolean,
  contextColumn: string | undefined,
): number {
  const column = table.columns.find((c) => c.name === columnName);
  if (!column) return 0;
  return (
    (direct ? 1 : 0) +
    (column.nullable ? 0 : 1) +
    (isUnique(table, columnName, contextColumn) ? 1 : 0) +
    typePoints(column.type)
  );
}

/** What a table's record display scores through a link to it: more than any
 * column can (four), since it's what the app names the table's records by. */
const RECORD_DISPLAY_POINTS = 5;

/** The candidate columns for a preview of `table`: its own columns, minus the
 * foreign keys (never shown as the raw id they hold) and minus the contextual
 * filter (the same value on every row it appears beside), plus one level of
 * recursion through each remaining foreign key — or, for a key to a table with
 * a record display (`builtInRecordDisplay`), that display alone. */
function assembleCandidates(
  tables: readonly SchemaTable[],
  table: SchemaTable,
  contextColumn: string | undefined,
): Candidate[] {
  const links = schemaLinks(tables);
  const byName = new Map(tables.map((t) => [t.name, t]));
  const candidates: Candidate[] = [];

  for (const column of table.columns) {
    if (column.name === contextColumn) continue;
    const link = links.find(
      (l) => l.fromTable === table.name && l.fromColumn === column.name,
    );
    if (link) {
      // An attachment is shown by its field, never previewed through its
      // record's type and size.
      if (link.toTable === APP_TABLES.attachment) continue;
      const target = byName.get(link.toTable);
      if (!target) continue;
      const named = builtInRecordDisplay(target.name);
      if (named !== null) {
        candidates.push({
          path: `${column.name}.${named}`,
          points: RECORD_DISPLAY_POINTS,
          temporal: false,
        });
        continue;
      }
      for (const sub of target.columns) {
        candidates.push({
          path: `${column.name}.${sub.name}`,
          points: score(target, sub.name, false, undefined),
          temporal: isTemporal(sub.type),
        });
      }
    } else {
      candidates.push({
        path: column.name,
        points: score(table, column.name, true, contextColumn),
        temporal: isTemporal(column.type),
      });
    }
  }
  return candidates;
}

/** The columns a preview displays: those tied for the top score, capped at the
 * first two in assembly order. */
function pickDisplay(candidates: readonly Candidate[]): Candidate[] {
  if (candidates.length === 0) return [];
  const max = Math.max(...candidates.map((c) => c.points));
  return candidates.filter((c) => c.points === max).slice(0, 2);
}

/** The sorting section: `order` first when the table has such a column, then the
 * display columns (temporal ones descending, so the most recent is on top), then
 * the record's identifying key for an order that holds still across refreshes.
 * The contextual filter column is skipped throughout — it's constant over the
 * whole result set. */
function buildSort(
  table: SchemaTable,
  chosen: readonly Candidate[],
  contextColumn: string | undefined,
): string {
  const terms: { path: string; descending: boolean }[] = [];
  const push = (path: string, descending: boolean) => {
    if (path === contextColumn) return;
    if (terms.some((t) => t.path === path)) return;
    terms.push({ path, descending });
  };

  if (table.columns.some((c) => c.name === "order")) push("order", false);
  for (const candidate of chosen) push(candidate.path, candidate.temporal);
  for (const column of identifyingColumns(table)) push(column, false);

  // Two literal backslashes mark a sort term; a trailing `\d` makes it
  // descending (both verified against the vendored compiler).
  return terms
    .map((t) => `\\\\${t.path}${t.descending ? " \\d" : ""}`)
    .join(" ");
}

/** The display and sort sections for a preview of records from `tableName`.
 *
 * `contextColumn` names the column the query already pins to one value — the
 * referencing column of a multi-record field (`credit.track`, when listing one
 * track's credits). It is left out of the display and the sort, and it makes a
 * column it shares a two-column unique constraint with count as unique.
 *
 * A table the app names records of by a column (`builtInRecordDisplay`: a
 * playlist, by its name) is previewed by that column alone.
 *
 * An unknown table (or one with nothing worth showing) yields an empty spec; the
 * caller falls back to the record's key. */
export function embedSpec(
  tables: readonly SchemaTable[],
  tableName: string,
  contextColumn?: string,
): EmbedSpec {
  const table = tables.find((t) => t.name === tableName);
  if (!table) return { display: [], sort: "" };
  const named = builtInRecordDisplay(tableName);
  const chosen =
    named !== null && named !== contextColumn
      ? [{ path: named, points: RECORD_DISPLAY_POINTS, temporal: false }]
      : pickDisplay(assembleCandidates(tables, table, contextColumn));
  if (chosen.length === 0) return { display: [], sort: "" };
  return {
    display: chosen.map((c) => `$${c.path}`),
    sort: buildSort(table, chosen, contextColumn),
  };
}

/** `spec` as a field's customization overrules it: what the user wrote replaces the
 * generated section, even if it's blank, which shows the key and sorts by it the way
 * a table with nothing to generate does. With nothing customized this is `spec`
 * itself, which is how a caller can tell. */
export function customizedSpec(
  spec: EmbedSpec,
  custom: { display: string | null; sorting: string | null } | undefined,
): EmbedSpec {
  const display = custom?.display ?? null;
  const sorting = custom?.sorting ?? null;
  if (display === null && sorting === null) return spec;
  return {
    display:
      display === null ? spec.display : display.trim() === "" ? [] : [display],
    sort: sorting ?? spec.sort,
  };
}

/** The Querydown a field's query runs by default: the text its display and sorting
 * editors open with, before the user has written their own. Where `spec` has nothing
 * to offer, that's the key, which is what the query goes by then. */
export function defaultEmbedSections(
  spec: EmbedSpec,
  keyColumns: readonly string[],
): { display: string; sorting: string } {
  return {
    display: spec.display.join(" ") || keyColumns.map((c) => `$${c}`).join(" "),
    sorting: spec.sort || keyColumns.map((c) => `\\\\${c}`).join(" "),
  };
}

/** The query behind one embedded record: the preview columns of the single
 * record `key` identifies. Used for a scalar linked record field, whose id
 * arrives with the parent record's own data.
 *
 * The result's columns are positional — one per entry of `spec.display`. */
export function embeddedRecordQuery(
  tables: readonly SchemaTable[],
  table: string,
  key: RecordKey,
  spec: EmbedSpec,
): RecordQuery {
  return {
    base: table,
    filter: keyConditions(tables, table, [key]),
    sort: "",
    display: spec.display.join(" "),
  };
}

/** The sorting and display the record picker on a table opens with, until the
 * user writes their own for the table: what's generated for previewing its
 * records (`embedSpec`, with no contextual filter). */
export function recordPickerDefaults(
  tables: readonly SchemaTable[],
  table: string,
): { sort: string; display: string } {
  const spec = embedSpec(tables, table);
  return { sort: spec.sort, display: spec.display.join(" ") };
}

/** The sorting and display the record picker on `table` opens with until the
 * user writes their own, and goes back to on "Restore default": the app's for
 * the table (`builtIns/tables.ts`), each where it has one, else `generated` —
 * in the record editor, what the field previews its records with. */
export function recordPickerSections(
  table: string,
  generated: { sort: string; display: string },
): { sort: string; display: string } {
  return {
    sort: builtInPickerSetting(table, "recordPickerSorting") ?? generated.sort,
    display:
      builtInPickerSetting(table, "recordPickerDisplay") ?? generated.display,
  };
}

/** Whether the record picker's sort or display, `text`, is other than its
 * default: what offers "Restore default". Whitespace at either end doesn't
 * count, since it asks nothing different of the query. */
export function differsFromDefault(text: string, defaultText: string): boolean {
  return text.trim() !== defaultText.trim();
}

/** The query behind the modal record picker: the records of `table` the user's
 * filter admits, previewed the same way the form's embedded records are.
 *
 * `filter`, `sort` and `display` are the *live* sections of the picker — the
 * search box the user types into and the sort/display builders beside it, which
 * open pre-filled from {@link embedSpec} — rather than being derived here.
 *
 * The result's columns are positional: `keyColumns` first (how the picked record
 * is addressed once it's chosen), then whatever `display` asks for, which is
 * handed to the embedded record widget as it stands so choosing a record needs
 * no further request. */
export function recordPickerQuery(
  table: string,
  keyColumns: readonly string[],
  filter: string,
  sort: string,
  display: string,
): RecordQuery {
  const keys = keyColumns.map((c) => `$${c}`);
  return {
    base: table,
    filter,
    sort,
    display: [...keys, display.trim()].filter(Boolean).join(" "),
  };
}

/** The query behind a multi-record field: every record of `field.table` whose
 * `field.column` points at one of the records `parents` identifies, in one
 * request — the identifying columns (which is how each child record is addressed
 * afterwards), the preview columns its embedded record shows, and `columns`,
 * every column of the table.
 *
 * Those last are what decides which of the records that come back are *the same
 * record but for the parent it hangs off* — the rows the form collapses into one
 * (see `record/childGroups.ts`). Fetching a table's columns to compare them is
 * the price of one query for the whole list; with one parent to list, the
 * comparison is an identity and they go unread.
 *
 * The result's columns are positional: `field.keyColumns` first, then
 * `spec.display`, then `columns`. With no preview columns to be had, the keys
 * stand in for them and order the list themselves. The preview is on a line of its
 * own, so a `//` comment ending what the user wrote doesn't swallow `columns`. */
export function childRecordsQuery(
  field: MultiRecordField,
  parents: readonly string[],
  spec: EmbedSpec,
  columns: readonly string[],
): RecordQuery {
  const keys = field.keyColumns.map((c) => `$${c}`);
  return {
    ...childRecordsTabQuery(field, parents, spec),
    display: [
      [...keys, ...spec.display].join(" "),
      columns.map((c) => `$${c}`).join(" "),
    ].join("\n"),
  };
}

/** The records behind a multi-record field as a query of their own — what
 * opening the field in a new query tab starts from. The same records in the same
 * order as {@link childRecordsQuery}, but displaying only what their embedded
 * records show: the preview columns, or the keys standing in for them. Nothing
 * here collapses anything, so the records of several parents arrive as the rows
 * they are. */
export function childRecordsTabQuery(
  field: MultiRecordField,
  parents: readonly string[],
  spec: EmbedSpec,
): RecordQuery {
  const keys = field.keyColumns.map((c) => `$${c}`);
  return {
    base: field.table,
    filter: linkConditions(`${field.column}.id`, parents),
    sort: spec.sort || field.keyColumns.map((c) => `\\\\${c}`).join(" "),
    display: (spec.display.length > 0 ? spec.display : keys).join(" "),
  };
}
