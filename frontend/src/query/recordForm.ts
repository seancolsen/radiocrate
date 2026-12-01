// The record editor's *structure*: which fields a record's form has, and the
// Querydown that loads their data. Pure — schema in, field list and query text
// out — so it's unit-testable and holds no reactive or DOM state (the reactive
// model lives in `components/record/formModel.ts`).
//
// Everything here follows from introspection alone, per the spec's "Form
// structure": every column of the edited table becomes a field, and every table
// that references it becomes a field too.

import type { FieldRef } from "api-client";
import { isInstantType } from "./timestamps";
import { pluralOrRaw } from "./entityNames";
import { APP_TABLES } from "./appTables";
import {
  identifyingColumns,
  schemaLinks,
  linkColumns,
  primaryKey,
  type SchemaTable,
} from "./schema";

/** One column/value pair of a record's identity. A composite key (`credit` is
 * keyed on `(track, artist)`) carries one per column, in constraint order. */
export interface KeyPart {
  column: string;
  value: string;
}

/** One record's identity, whole. The form deals in *sets* of these — the record
 * editor is always on some number of records, one being the ordinary case — and
 * every key in such a set names the same columns in the same order, since they
 * are all records of the same table. */
export type RecordKey = readonly KeyPart[];

/** The value category a column's data falls into — what picks a field label's
 * icon and color, and whether the value gets the expandable-text treatment.
 * Coarser than the SQL type on purpose: the form only distinguishes what it
 * renders differently. */
export type ValueType =
  "text" | "number" | "uuid" | "timestamp" | "boolean" | "other";

/** Fields common to every kind of form field. `key` identifies the field within
 * one record's form (a column name, or `#table` for a referencing field) and is
 * what expansion/edit state is keyed on. */
interface FieldBase {
  key: string;
  label: string;
}

/** A field backed by an ordinary column — text, number, timestamp, … */
export interface PrimitiveField extends FieldBase {
  kind: "primitive";
  column: string;
  valueType: ValueType;
  /** Whether the column holds an instant (a `TIMESTAMP`), stored as UTC civil
   * time, which the form shows and takes in the viewer's local time (see
   * `timestamps.ts`). A `DATE` or `TIME` is a timestamp field that doesn't. */
  instant: boolean;
  nullable: boolean;
  /** Whether this column is the table's primary key — issued by the database,
   * not the user, so the form never lets it be edited. */
  readOnly: boolean;
  /** Whether a single-column UNIQUE constraint keeps each record's value to
   * itself — which rules out offering it another record's. */
  unique: boolean;
}

/** A field backed by a foreign-key column, referencing one record in
 * `table`. Expanding it loads that record's own form (recursively). */
export interface ScalarLinkField extends FieldBase {
  kind: "scalarLink";
  column: string;
  /** The referenced table. */
  table: string;
  /** The column identifying a record there — `id`, by the FK convention. */
  keyColumn: string;
  nullable: boolean;
}

/** A field holding one attachment (`query/attachments.ts`): a column linking to
 * `/app/attachment`, whose value is the attachment's id (its content's hash),
 * or null. It's a link like any other in the schema, but the form shows what it
 * holds as an attachment, never as a record of `app.attachment`: its value is
 * loaded, edited and saved as a primitive field's is. */
export interface AttachmentField extends FieldBase {
  kind: "attachment";
  column: string;
  nullable: boolean;
}

/** A field standing for the set of records in `table` that reference this one
 * through `column`. Expanding it lists them. */
export interface MultiRecordField extends FieldBase {
  kind: "multiRecord";
  /** The referencing table. */
  table: string;
  /** The column *there* that points back at the record being edited. */
  column: string;
  /** The columns identifying one record of `table` (empty when it has no unique
   * constraint at all — such a field can be counted but not listed). */
  keyColumns: readonly string[];
  /** Whether the records are in an order the user keeps by hand: `table` has a
   * column named `order`, which the form numbers for them as they're added and
   * rearranged rather than showing it as a field. */
  ordered: boolean;
  /** Set when `table` is a *join table* — its only two columns are required
   * links, `column` and this one — whose records stand for the records this
   * link points at (a track's tags, through `track_tag`). It's those records a
   * row of the field shows when it's opened. */
  join?: JoinLink;
}

/** The other side of a join table's records (see `MultiRecordField.join`). */
export interface JoinLink {
  /** The join table's column pointing at it. */
  column: string;
  /** The table it points at. */
  table: string;
  /** The column identifying a record there. */
  keyColumn: string;
}

/** A field standing for a contextual query (`query/contextualQuery.ts`): the
 * records a query the user wrote finds for this record, through `@id`. Not built
 * from the schema like the others but from the queries written for the record's
 * table, and it has no column behind it — the form adds it to a record's fields
 * (see `contextFields`), and loading the record's own data passes it by. */
export interface ContextQueryField extends FieldBase {
  kind: "contextQuery";
  /** The contextual query's id. */
  queryId: string;
  /** Whether the query is one of the app's own, which the user can rename,
   * rewrite and reset, but not remove. */
  builtIn: boolean;
  /** The table the query lists. */
  table: string;
  /** The columns identifying one of its records. */
  keyColumns: readonly string[];
}

/** A field standing for a computed column (`query/computedColumns.ts`): what a
 * Querydown expression named as a column of the record's table computes for
 * this record. Like a contextual query's, it's not built from the schema but
 * from what's been defined for the table, and has no column behind it: the
 * form adds it to a record's fields (see `computedFields`), reads its value in
 * a query of its own, and never writes it. */
export interface ComputedField extends FieldBase {
  kind: "computed";
  /** The computed column's name, as a query refers to it. */
  name: string;
  /** Whether the column is one of the app's own, which the user can neither
   * rename nor remove. */
  builtIn: boolean;
}

export type FormField =
  | PrimitiveField
  | ScalarLinkField
  | AttachmentField
  | MultiRecordField
  | ContextQueryField
  | ComputedField;

/** The fields holding a record's own data — every one but a contextual query
 * and a computed column, which the record's load knows nothing about. */
export type DataField = Exclude<FormField, ContextQueryField | ComputedField>;

/** Whether `field` holds the record's own data (see {@link DataField}). */
export function isDataField(field: FormField): field is DataField {
  return field.kind !== "contextQuery" && field.kind !== "computed";
}

/** DuckDB type names, uppercased, grouped into {@link ValueType}s. Prefix
 * matching handles the parameterized spellings (`VARCHAR(20)`, `DECIMAL(4,2)`,
 * `TIMESTAMP WITH TIME ZONE`, `TIMESTAMP_S`, …). */
const TYPE_PREFIXES: readonly (readonly [string, ValueType])[] = [
  ["UUID", "uuid"],
  ["VARCHAR", "text"],
  ["CHAR", "text"],
  ["BPCHAR", "text"],
  ["TEXT", "text"],
  ["STRING", "text"],
  ["TIMESTAMP", "timestamp"],
  ["DATE", "timestamp"],
  ["TIME", "timestamp"],
  ["BOOL", "boolean"],
  ["TINYINT", "number"],
  ["SMALLINT", "number"],
  ["INTEGER", "number"],
  ["INT", "number"],
  ["BIGINT", "number"],
  ["HUGEINT", "number"],
  ["UTINYINT", "number"],
  ["USMALLINT", "number"],
  ["UINTEGER", "number"],
  ["UBIGINT", "number"],
  ["DECIMAL", "number"],
  ["NUMERIC", "number"],
  ["REAL", "number"],
  ["FLOAT", "number"],
  ["DOUBLE", "number"],
];

/** The value category of a column type. An unrecognized type (a user-defined
 * ENUM comes through under its own name) reads as "other": displayed as one
 * truncated line, like every non-text value. */
export function valueTypeOf(type: string | undefined): ValueType {
  const upper = (type ?? "").trim().toUpperCase();
  for (const [prefix, value] of TYPE_PREFIXES) {
    if (upper.startsWith(prefix)) return value;
  }
  return "other";
}

/** The fields of `tableName`'s form, in the spec's order: the table's own
 * columns as introspection gives them, then one field per referencing table,
 * alphabetically.
 *
 * `hidden` drops columns from the form — the contextual filter of a record
 * reached *through* a multi-record field (every credit listed under a track has
 * the same `track`, so that field is noise). It only hides the field; the column
 * still identifies the record for loading. The fields the *user* has hidden and
 * rearranged are a matter of how the form renders these, not of which there are
 * (`fieldMetadata.ts`).
 *
 * Returns `[]` for a table the schema doesn't have. */
export function buildFormFields(
  tables: readonly SchemaTable[],
  tableName: string,
  hidden: readonly string[] = [],
): DataField[] {
  const table = tables.find((t) => t.name === tableName);
  if (!table) return [];
  const links = schemaLinks(tables);
  const byName = new Map(tables.map((t) => [t.name, t]));
  const pk = primaryKey(table);

  const fields: DataField[] = [];
  for (const column of table.columns) {
    if (hidden.includes(column.name)) continue;
    const link = links.find(
      (l) => l.fromTable === tableName && l.fromColumn === column.name,
    );
    const target = link && byName.get(link.toTable);
    if (link?.toTable === APP_TABLES.attachment) {
      // An attachment field: the link is what makes it one (spec §5.2).
      fields.push({
        kind: "attachment",
        key: column.name,
        label: column.name,
        column: column.name,
        nullable: column.nullable,
      });
    } else if (link && target) {
      fields.push({
        kind: "scalarLink",
        key: column.name,
        label: column.name,
        column: column.name,
        table: link.toTable,
        keyColumn: primaryKey(target) ?? "id",
        nullable: column.nullable,
      });
    } else {
      fields.push({
        kind: "primitive",
        key: column.name,
        label: column.name,
        column: column.name,
        valueType: valueTypeOf(column.type),
        instant: isInstantType(column.type),
        nullable: column.nullable,
        readOnly: column.name === pk,
        unique: table.uniqueConstraints.some(
          (cols) => cols.length === 1 && cols[0] === column.name,
        ),
      });
    }
  }

  const referencing = links
    .filter((l) => l.toTable === tableName && l.fromTable !== tableName)
    .sort((a, b) => a.fromTable.localeCompare(b.fromTable));
  for (const link of referencing) {
    const child = byName.get(link.fromTable);
    if (!child) continue;
    const join = joinLink(tables, child, link.fromColumn);
    fields.push({
      kind: "multiRecord",
      key: `#${link.fromTable}`,
      label: pluralOrRaw(link.fromTable),
      table: link.fromTable,
      column: link.fromColumn,
      keyColumns: identifyingColumns(child),
      ordered: child.columns.some((c) => c.name === "order"),
      ...(join ? { join } : {}),
    });
  }
  return fields;
}

/** The far side of `table`, when it's a join table as seen from the records its
 * `column` points at: it has two columns and no more, both required and both
 * links — `column`, and the one returned. `undefined` for any other table. */
export function joinLink(
  tables: readonly SchemaTable[],
  table: SchemaTable,
  column: string,
): JoinLink | undefined {
  // Any column beyond the two — a credit's `role`, say — is something the
  // record says for itself, which showing the far side in its place would hide.
  if (table.columns.length !== 2) return undefined;
  const required = table.columns.filter((c) => !c.nullable);
  if (required.length !== 2) return undefined;
  if (!required.some((c) => c.name === column)) return undefined;
  const links = schemaLinks(tables).filter((l) => l.fromTable === table.name);
  const linked = (name: string) => links.find((l) => l.fromColumn === name);
  if (!linked(column)) return undefined;
  const other = required.find((c) => c.name !== column);
  const link = other && linked(other.name);
  const target = link && tables.find((t) => t.name === link.toTable);
  if (!link || !target) return undefined;
  return {
    column: link.fromColumn,
    table: link.toTable,
    keyColumn: primaryKey(target) ?? "id",
  };
}

/** Which field `field` is, in the terms the database stores what's customized about
 * it (`fieldMetadata.ts`). Unlike `key`, which only has to tell a form's fields
 * apart, this says what the field stands for. */
export function fieldRef(field: FormField): FieldRef {
  switch (field.kind) {
    case "multiRecord":
      return {
        multiLink: {
          relatedTableName: field.table,
          fkColumnName: field.column,
        },
      };
    case "contextQuery":
      return { contextualQuery: field.queryId };
    case "computed":
      return { computedColumn: field.name };
    default:
      return { columnName: field.column };
  }
}

/** A Querydown query in the four parts `compile_sections` takes. The record
 * editor's own queries write no `definitions` — they query real columns only — but
 * any query carrying Querydown the user wrote runs under the prelude, which is
 * what defines the computed columns, comparisons and text searches it may use:
 * a contextual query (with `@id` defined too), the sorting and display of a
 * field's embedded records, the record picker's sections, and the query reading
 * a record's computed columns. */
export interface RecordQuery {
  base: string;
  filter: string;
  sort: string;
  display: string;
  definitions?: string;
  /** At most this many rows (the global search's pages). */
  limit?: number;
  /** Skipping this many rows first. */
  offset?: number;
}

/** `query`, compiled under `definitions` — the prelude, for a query carrying the
 * user's Querydown. Left as it is when there are none. */
export function underDefinitions(
  query: RecordQuery,
  definitions: string,
): RecordQuery {
  return definitions.trim() === "" ? query : { ...query, definitions };
}

/** A value as a Querydown string literal; the compiler emits a properly quoted
 * SQL literal from it. Querydown strings are raw — a backslash is an ordinary
 * character — and can't contain their own quote, so this quotes with `quote`,
 * or the other kind when the value contains `quote`. A value containing both
 * kinds becomes an escaped flagged string (`^e"…"`), the one form that takes
 * escapes. */
export function quoteValue(value: string, quote: '"' | "'" = '"'): string {
  const other = quote === '"' ? "'" : '"';
  if (!value.includes(quote)) return `${quote}${value}${quote}`;
  if (!value.includes(other)) return `${other}${value}${other}`;
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll(quote, `\\${quote}`);
  return `^e${quote}${escaped}${quote}`;
}

/** Querydown conditions matching exactly the records of `table` that `keys`
 * identifies. `:=` is the exact-equality operator — plain `:` would compile to a
 * substring match on a text column.
 *
 * A key column that links to another table is compared through the link, by the
 * `id` it holds (`track.id`): comparing the link itself goes through the linked
 * table's linked record comparison (`tableSettings.ts`), which compares a
 * track's title, say, rather than its id. So `credit`, keyed on its links
 * `(track, artist)`, gets `track.id` and `artist.id` conditions.
 *
 * The columns of one key are AND-ed, as newline-separated conditions always
 * are. Several keys are OR-ed: `[…]` encloses alternatives, and each key's
 * conditions go in a `{…}` group of their own so that a composite key stays one
 * alternative rather than dissolving into the OR.
 *
 * ```
 * [
 *   {
 *     track.id:="t1"
 *     artist.id:="a1"
 *   }
 *   {
 *     track.id:="t2"
 *     artist.id:="a2"
 *   }
 * ]
 * ```
 */
export function keyConditions(
  tables: readonly SchemaTable[],
  table: string,
  keys: readonly RecordKey[],
): string {
  const links = linkColumns(tables, table);
  const path = (column: string) =>
    links.has(column) ? `${column}.id` : column;
  const conditions = (key: RecordKey) =>
    key.map((p) => `${path(p.column)}:=${quoteValue(p.value)}`);
  // One record needs no alternatives, and reads better without them.
  if (keys.length <= 1) return conditions(keys[0] ?? []).join("\n");
  const groups = keys.map(
    (key) =>
      `  {\n${conditions(key)
        .map((c) => `    ${c}`)
        .join("\n")}\n  }`,
  );
  return `[\n${groups.join("\n")}\n]`;
}

/** Querydown conditions matching every record whose `column` is one of
 * `values` — the children of all the records the form is on, in one query.
 *
 * To match a link by the id it holds, `column` names the id through the link
 * (`track.id`, not `track`): comparing a link itself goes through the linked
 * table's linked record comparison (`tableSettings.ts`), which compares a
 * track's title, say, rather than its id.
 *
 * Bare conditions inside `[…]` are alternatives, which is exactly what's wanted
 * here: unlike a composite key, one condition is one whole alternative, so no
 * `{…}` groups are needed.
 *
 * ```
 * [
 *   track.id:="t1"
 *   track.id:="t2"
 * ]
 * ```
 *
 * One value needs no alternatives, and reads better without them. */
export function linkConditions(
  column: string,
  values: readonly string[],
): string {
  const conditions = values.map((v) => `${column}:=${quoteValue(v)}`);
  if (conditions.length <= 1) return conditions[0] ?? "";
  return `[\n${conditions.map((c) => `  ${c}`).join("\n")}\n]`;
}

/** A record's key values as one string, so a row of {@link recordDataQuery} can
 * be matched back to the record it belongs to. */
export function keySignature(values: readonly (string | null)[]): string {
  return JSON.stringify(values);
}

/** The display expression loading one field: the column's value, or — for a
 * referencing field — the count of related records, which is all the collapsed
 * form shows and all the initial load fetches. */
function displayExpr(field: DataField): string {
  return field.kind === "multiRecord" ? `$#${field.table}` : `$${field.column}`;
}

/** The query loading the data behind one node of the form: every intrinsic
 * field's value plus every referencing field's record count, for each of the
 * records `keys` identifies. Nested data is left to expansion.
 *
 * One query answers for every record — the rows come back in no particular
 * order, so the key columns are displayed ahead of the fields and each row is
 * matched to its record by them ({@link keySignature}). A key column that is a
 * field too is therefore displayed twice, which costs a duplicated column in the
 * SQL and keeps the offsets uniform.
 *
 * The result's columns are positional: the key columns first, then one per entry
 * of `fields`, in order. */
export function recordDataQuery(
  tables: readonly SchemaTable[],
  table: string,
  fields: readonly DataField[],
  keys: readonly RecordKey[],
): RecordQuery {
  const keyColumns = keys[0]?.map((p) => `$${p.column}`) ?? [];
  return {
    base: table,
    filter: keyConditions(tables, table, keys),
    sort: "",
    display: [...keyColumns, ...fields.map(displayExpr)].join(" "),
  };
}

// The query listing the records behind a multi-record field lives in
// `embeddedRecord.ts`: it fetches each child's preview columns alongside its
// key, and which columns those are is that module's business.
