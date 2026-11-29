// The Data structure page's tree: the ids its items go by, and what it lists
// under a table. Pure, like the rest of `query/` — the app store holds which
// items are open, and the page renders through these.
//
// The tree, with each item's id:
//
//   Tables                      tables
//     <table>                   table:<name>
//     <schema>                  schema:<schema> (another schema's tables,
//       <table>                 table:/<schema>/<name> after the app's own)
//       Fields                  table:<name>/fields
//         <field>               table:<name>/fields/<fieldRefKey>
//                               (a computed column's is keyed by its name, so
//                               renaming one moves what's open with it)
//       Constraints             table:<name>/constraints
//         <constraint>          table:<name>/constraints/<kind>:<columns>
//       Query settings          table:<name>/query
//         Filter presets        table:<name>/query/filter
//           <preset>            preset:<id>
//         Sorting presets       table:<name>/query/sort
//         Display presets       table:<name>/query/display
//         Text search           table:<name>/query/defaultTextSearch
//         Linked record comparison
//                               table:<name>/query/linkedRecordComparison
//         Record picker         table:<name>/query/recordPicker
//         Custom comparisons    table:<name>/query/comparisons
//           <comparison>        table:<name>/query/comparisons/<name>
//   Querydown prelude           prelude
//
// An id is only ever compared whole, never taken apart, so a table named with a
// `/` or a `:` in it is as good as any other.

import type {
  ColumnSummary,
  ComputedColumnRow,
  FieldRef,
  TableSummary,
} from "api-client";
import { computedFields } from "./computedColumns";
import type { ContextualQuery } from "./contextualQuery";
import { contextFields } from "./contextualQuery";
import type { Section } from "./definition";
import { fieldRefKey, orderFields, type TableMetadata } from "./fieldMetadata";
import { hasQueryEditor } from "./fieldQuery";
import { buildFormFields, type FormField } from "./recordForm";
import {
  CURRENT_SCHEMA,
  isCurrentSchemaTable,
  qualifiedTableName,
  splitTableName,
  type SchemaTable,
} from "./schema";
import type { PreludeSetting } from "./tableSettings";

/** The "Tables" item, at the top of the tree. */
export const TABLES_ITEM = "tables";

/** The "Querydown prelude" item, beside it. */
export const PRELUDE_ITEM = "prelude";

export const tableItemId = (table: string): string => `table:${table}`;

/** A schema other than the current one, among the tables. */
export const schemaItemId = (schema: string): string => `schema:${schema}`;

/** The items to open for `table`'s row to be on show: the list of tables, and
 * for a table of another schema, that schema's. Then the table's own. */
export function tablePath(table: string): string[] {
  const { schema } = splitTableName(table);
  return schema === CURRENT_SCHEMA
    ? [TABLES_ITEM, tableItemId(table)]
    : [TABLES_ITEM, schemaItemId(schema), tableItemId(table)];
}

export const fieldsItemId = (table: string): string =>
  `${tableItemId(table)}/fields`;

/** A table's "Constraints": its primary key and its unique constraints. */
export const constraintsItemId = (table: string): string =>
  `${tableItemId(table)}/constraints`;

export const structureFieldId = (table: string, field: FieldRef): string =>
  `${fieldsItemId(table)}/${fieldRefKey(field)}`;

export const querySettingsItemId = (table: string): string =>
  `${tableItemId(table)}/query`;

export const presetSectionItemId = (table: string, section: Section): string =>
  `${querySettingsItemId(table)}/${section}`;

export const presetItemId = (presetId: string): string => `preset:${presetId}`;

/** A table's settings under "Query settings" that aren't presets: its two
 * prelude settings, and its record picker. */
export type TableSettingItem = PreludeSetting | "recordPicker";

export const tableSettingItemId = (
  table: string,
  item: TableSettingItem,
): string => `${querySettingsItemId(table)}/${item}`;

/** The items to open for one of `table`'s settings to be on show. */
export function tableSettingPath(
  table: string,
  item: TableSettingItem,
): string[] {
  return [
    ...tablePath(table),
    querySettingsItemId(table),
    tableSettingItemId(table, item),
  ];
}

/** The items to open for the editor of `table`'s computed column `name` to be
 * on show. */
export function computedColumnPath(table: string, name: string): string[] {
  return [
    ...tablePath(table),
    fieldsItemId(table),
    structureFieldId(table, { computedColumn: name }),
  ];
}

export const comparisonsItemId = (table: string): string =>
  `${querySettingsItemId(table)}/comparisons`;

export const comparisonItemId = (table: string, name: string): string =>
  `${comparisonsItemId(table)}/${name}`;

/** The items to open for the editor of `table`'s custom comparison `name` to
 * be on show. */
export function comparisonPath(table: string, name: string): string[] {
  return [
    ...tablePath(table),
    querySettingsItemId(table),
    comparisonsItemId(table),
    comparisonItemId(table, name),
  ];
}

/** The items to open for `table`'s presets to be on show: all of them down to
 * `section`'s list, or down to "Query settings" without one. */
export function presetSectionPath(table: string, section?: Section): string[] {
  const path = [...tablePath(table), querySettingsItemId(table)];
  if (section !== undefined) path.push(presetSectionItemId(table, section));
  return path;
}

/** The items open in a tree nobody has opened or closed anything in: the list
 * of tables, each of them closed. */
export const DEFAULT_EXPANDED: readonly string[] = [TABLES_ITEM];

/** What kind of thing a field is, as the tree names it. */
export type StructureFieldKind = "column" | "related" | "computed" | "query";

/** The small label each kind of field wears. */
export const FIELD_KIND_LABELS: Record<StructureFieldKind, string> = {
  column: "Column",
  related: "Related",
  computed: "Computed",
  query: "Query",
};

export function structureFieldKind(field: FormField): StructureFieldKind {
  if (field.kind === "multiRecord") return "related";
  if (field.kind === "contextQuery") return "query";
  if (field.kind === "computed") return "computed";
  return "column";
}

/** The fields of a record of `table` in their default order, which is what the
 * user's arrangement of them starts from: its columns and the tables referring
 * to it, as the schema has them; then its computed columns; then its contextual
 * queries. `tables` are every schema's, as the record editor's are; contextual
 * queries are the current schema's tables' alone. */
export function defaultFields(
  tables: readonly SchemaTable[],
  table: string,
  computed: readonly ComputedColumnRow[],
  queries: readonly ContextualQuery[],
): FormField[] {
  const current = tables.filter((t) => isCurrentSchemaTable(t.name));
  return [
    ...buildFormFields(tables, table),
    ...computedFields(tables, table, computed),
    ...contextFields(current, table, queries),
  ];
}

/** Every field of `table`'s record editor form, hidden ones included, in the
 * order the user has arranged them. */
export function structureFields(
  tables: readonly SchemaTable[],
  table: string,
  computed: readonly ComputedColumnRow[],
  queries: readonly ContextualQuery[],
  metadata: TableMetadata,
): FormField[] {
  return orderFields(defaultFields(tables, table, computed, queries), metadata);
}

/** Whether a field's row opens into anything: its query's editor, for a
 * contextual query or a related-records field, and its expression's, for a
 * computed column. A column has none — a linked one included, whose record's
 * display is the record editor's to write. */
export function isFieldExpandable(field: FormField): boolean {
  if (field.kind === "computed") return true;
  return field.kind !== "scalarLink" && hasQueryEditor(field);
}

/** A count of things: "12,509 rows", "1 column". */
export const countLabel = (n: number, one: string, many: string): string =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** A percentage with no more digits than it needs: whole, unless that would
 * round a few NULLs away to "0%" or call "100%" on a column that has values. */
function percent(value: number): string {
  const digits =
    (value > 0 && value < 1) || (value > 99 && value < 100) ? 2 : 0;
  return String(Number(value.toFixed(digits)));
}

/** A column's statistics: "45 distinct, 20% NULL". The distinct count is an
 * estimate, which on a large table can overshoot the rows there are to hold
 * distinct values — so it's held to that. A table with no rows has no share of
 * NULLs to report. */
export function columnStatsLabel(
  column: ColumnSummary,
  rowCount: number,
): string {
  const distinct = Math.min(column.approxUnique, rowCount);
  const parts = [`${distinct.toLocaleString("en-US")} distinct`];
  if (column.nullPercentage !== null) {
    parts.push(`${percent(column.nullPercentage)}% NULL`);
  }
  return parts.join(", ");
}

/** A type longer than this is shown with its parameters folded away. */
const COMPACT_TYPE_LENGTH = 24;

/** A column's DuckDB type as the Data structure page lists it beside the
 * column: as it is when it's short, and otherwise with what's inside each of
 * its outermost parentheses folded to "…" — `STRUCT(…)[]`, `ENUM(…)` — so a
 * nested type doesn't take over the row. Quoted names and values, which may
 * hold parentheses of their own, are skipped over whole. The page puts the
 * type in full in a tooltip. */
export function compactType(type: string): string {
  if (type.length <= COMPACT_TYPE_LENGTH) return type;
  let out = "";
  let depth = 0;
  let quote: string | null = null;
  for (const ch of type) {
    if (quote !== null) {
      if (ch === quote) quote = null;
      if (depth === 0) out += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      if (depth === 0) out += ch;
    } else if (ch === "(") {
      if (depth === 0) out += "(…";
      depth++;
    } else if (ch === ")" && depth > 0) {
      depth--;
      if (depth === 0) out += ")";
    } else if (depth === 0) {
      out += ch;
    }
  }
  // Unbalanced: what was cut off isn't closed.
  if (depth > 0) out += ")";
  return out;
}

/** The summary of one table, by name (`qualifiedTableName`'s). */
export function tableSummary(
  summaries: readonly TableSummary[],
  table: string,
): TableSummary | undefined {
  return summaries.find((t) => qualifiedTableName(t.schema, t.name) === table);
}
