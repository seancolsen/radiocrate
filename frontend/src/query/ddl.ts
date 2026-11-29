// Changes to the database's structure, as the Data structure page and the
// record editor ask for them: what a column's dialog holds, and the `ddl`
// operations that make it so. Pure, like the rest of `query/` — the app store
// sends the operations (`runDdl`) and the dialogs render through these.
//
// What may be changed at all is `locks.ts`'s to say; the server checks it
// again.

import type { ConstraintKind, DdlOperation, LinkTarget } from "api-client";
import { APP_TABLES } from "./appTables";
import { legalIdentifier } from "./identifiers";
import {
  qualifiedTableName,
  tableLabel,
  tableRef,
  type SchemaColumn,
  type SchemaTable,
} from "./schema";

// ── Types ───────────────────────────────────────────────────────────────────

/** A type a column's dialog offers by name, with the SQL that spells it. */
export interface ColumnTypeOption {
  label: string;
  type: string;
}

/** The types offered by name. Anything else DuckDB has is typed as SQL, under
 * "Other". A moment in time is a `TIMESTAMP`, which holds UTC like every other
 * in the database (`specs/2026-11-utc-timestamps`); `TIMESTAMPTZ` isn't
 * offered. */
export const COLUMN_TYPES: readonly ColumnTypeOption[] = [
  { label: "Text", type: "VARCHAR" },
  { label: "Whole number", type: "BIGINT" },
  { label: "Decimal number", type: "DOUBLE" },
  { label: "Yes or no", type: "BOOLEAN" },
  { label: "Date", type: "DATE" },
  { label: "Date and time", type: "TIMESTAMP" },
  { label: "Duration", type: "INTERVAL" },
  { label: "Id", type: "UUID" },
];

/** Whether `type` is one the dialog offers by name. */
export const isOfferedType = (type: string): boolean =>
  COLUMN_TYPES.some((option) => option.type === type.trim().toUpperCase());

/** What the dialog calls the type of an attachment field: a column that links
 * to `/app/attachment`. It's offered beside {@link COLUMN_TYPES} but isn't
 * one of them, since it isn't a SQL type: choosing it is the draft's
 * `link` (`isAttachmentDraft`). */
export const ATTACHMENT_TYPE_LABEL = "Attachment";

/** The type an attachment field's column takes: `app.attachment`'s key's. */
const ATTACHMENT_KEY_TYPE = "VARCHAR";

// ── Names ───────────────────────────────────────────────────────────────────

/** What the user `typed` as the name of a table or a column, made into a name
 * a query can say (`legalIdentifier`): "Last seen" is `Last_seen`. Empty for
 * nothing typed. */
export const legalName = (typed: string): string => legalIdentifier(typed, "");

/** Why `name` can't be given to a new table, or `null` when it can. `taken`
 * holds the names of the tables beside it, lowercased. */
export function tableNameProblem(
  name: string,
  taken: ReadonlySet<string>,
): string | null {
  if (name === "") return "A table needs a name.";
  if (taken.has(name.toLowerCase())) {
    return `There's a table named ${name} already.`;
  }
  return null;
}

/** Why `name` can't be given to a column, or `null` when it can. `taken` holds
 * the names of the table's other fields a query says the same way — its
 * columns and its computed columns — lowercased. */
export function columnNameProblem(
  name: string,
  taken: ReadonlySet<string>,
): string | null {
  if (name === "") return "A column needs a name.";
  if (taken.has(name.toLowerCase())) {
    return `There's a field named ${name} already.`;
  }
  return null;
}

/** The names of the tables in `table`'s schema, lowercased, but for its own:
 * what a new name for it can't be. `table` may be one that isn't there yet. */
export function takenTableNames(
  tables: readonly SchemaTable[],
  schema: string,
  except?: string,
): Set<string> {
  const taken = new Set<string>();
  for (const t of tables) {
    const ref = tableRef(t.name);
    if (ref.schemaName === schema && t.name !== except) {
      taken.add(ref.tableName.toLowerCase());
    }
  }
  return taken;
}

// ── Links ───────────────────────────────────────────────────────────────────

/** The column a link to `table` holds: its primary key, when that's a single
 * column. */
export function linkKey(table: SchemaTable): SchemaColumn | undefined {
  const key = table.primaryKeyColumns;
  if (key?.length !== 1) return undefined;
  return table.columns.find((column) => column.name === key[0]);
}

/** The tables a column can link to: those with a single-column primary key for
 * it to hold. `/app/attachment` isn't among them: a link there is chosen as
 * the Attachment type. */
export function linkTargets(tables: readonly SchemaTable[]): SchemaTable[] {
  return tables.filter(
    (table) =>
      table.name !== APP_TABLES.attachment && linkKey(table) !== undefined,
  );
}

/** A table's name for the wire, as a link's target. */
function linkTarget(table: string): LinkTarget {
  return tableRef(table);
}

/** A table's name as a list that mixes schemas shows it: alone in the current
 * schema, with its schema before it in another (`app.playlist`). */
export function tableDisplayName(table: string): string {
  const { schemaName, tableName } = tableRef(table);
  return qualifiedTableName(schemaName, tableName) === tableName
    ? tableName
    : `${schemaName}.${tableName}`;
}

// ── A column's dialog ───────────────────────────────────────────────────────

/** What a column's dialog holds: the column as the user wants it. */
export interface ColumnDraft {
  /** As typed: `legalName` of it is the name the column gets. */
  name: string;
  /** The column's type, as SQL. Unread while it links (`link`), when its type
   * is the linked table's key's. */
  type: string;
  /** Whether the column refuses NULL. */
  required: boolean;
  /** The column's default, as a SQL expression. Empty for none. */
  default: string;
  /** The table the column links to, as the app names it, or `null`. */
  link: string | null;
}

/** The dialog for a column that isn't there yet. */
export const NEW_COLUMN_DRAFT: ColumnDraft = {
  name: "",
  type: "VARCHAR",
  required: false,
  default: "",
  link: null,
};

/** Whether a draft is of an attachment field: Attachment is its type. */
export const isAttachmentDraft = (draft: ColumnDraft): boolean =>
  draft.link === APP_TABLES.attachment;

/** The draft as its operations read it. An attachment field holds an
 * attachment or nothing, with no default, whatever the hidden Required and
 * Default were left at. */
function effectiveDraft(draft: ColumnDraft): ColumnDraft {
  return isAttachmentDraft(draft)
    ? { ...draft, required: false, default: "" }
    : draft;
}

/** The dialog for `column`, as it is. */
export function columnDraft(column: SchemaColumn): ColumnDraft {
  return {
    name: column.name,
    type: column.type ?? "",
    required: !column.nullable,
    default: column.default ?? "",
    link: column.link ?? null,
  };
}

/** The type a draft's column has: its own, or its linked table's key's. */
export function draftType(
  tables: readonly SchemaTable[],
  draft: ColumnDraft,
): string {
  if (draft.link === null) return draft.type.trim();
  const target = tables.find((t) => t.name === draft.link);
  const fallback = isAttachmentDraft(draft)
    ? ATTACHMENT_KEY_TYPE
    : draft.type.trim();
  return (target && linkKey(target)?.type) ?? fallback;
}

/** The operation that adds the column a draft describes to `table`. An
 * attachment field's is a nullable link to `app.attachment` with no default,
 * which takes the key's type. */
export function addColumnOperation(
  table: string,
  drafted: ColumnDraft,
): DdlOperation {
  const draft = effectiveDraft(drafted);
  const fallback = draft.default.trim();
  return {
    op: "addColumn",
    ...tableRef(table),
    columnName: legalName(draft.name),
    dataType: draft.link === null ? draft.type.trim() : null,
    notNull: draft.required,
    default: fallback === "" ? null : fallback,
    link: draft.link === null ? null : linkTarget(draft.link),
  };
}

const sameType = (a: string | undefined, b: string): boolean =>
  (a ?? "").trim().toUpperCase() === b.trim().toUpperCase();

/** The operations that make `column` of `table` what a draft describes, in an
 * order each can run in: none, when the draft is the column as it is.
 *
 * A link holds a key, so it's taken away before the column's type changes and
 * declared after. A required column of one of the app's tables keeps a default
 * throughout, so the default is set before the column is made required, and
 * taken away after it's made optional. The rename goes last, so every other
 * operation names the column as it is now.
 *
 * Attachment, as a type, is the link to `app.attachment`: a column made one
 * is made optional and loses its default, and one made another type loses the
 * link and keeps the attachments' ids, as text. */
export function columnChangeOperations(
  tables: readonly SchemaTable[],
  table: string,
  column: SchemaColumn,
  drafted: ColumnDraft,
): DdlOperation[] {
  const draft = effectiveDraft(drafted);
  const at = { ...tableRef(table), columnName: column.name };
  const operations: DdlOperation[] = [];

  const linkWas = column.link ?? null;
  const relinked = draft.link !== linkWas;
  if (relinked && linkWas !== null) {
    operations.push({ op: "setColumnLink", ...at, link: null });
  }
  const type = draftType(tables, draft);
  if (type !== "" && !sameType(column.type, type)) {
    operations.push({ op: "setColumnType", ...at, dataType: type });
  }

  const requiredWas = !column.nullable;
  const fallback = draft.default.trim();
  if (requiredWas && !draft.required) {
    operations.push({ op: "setColumnNotNull", ...at, notNull: false });
  }
  if (fallback !== (column.default ?? "")) {
    operations.push({
      op: "setColumnDefault",
      ...at,
      default: fallback === "" ? null : fallback,
    });
  }
  if (!requiredWas && draft.required) {
    operations.push({ op: "setColumnNotNull", ...at, notNull: true });
  }

  if (relinked && draft.link !== null) {
    operations.push({
      op: "setColumnLink",
      ...at,
      link: linkTarget(draft.link),
    });
  }
  const name = legalName(draft.name);
  if (name !== "" && name !== column.name) {
    operations.push({ op: "renameColumn", ...at, newName: name });
  }
  return operations;
}

// ── Constraints ─────────────────────────────────────────────────────────────

/** One of a table's constraints the Data structure page lists: its primary
 * key, or a unique constraint. */
export interface TableConstraint {
  kind: ConstraintKind;
  columns: readonly string[];
}

const sameColumns = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((column, i) => column === b[i]);

/** `table`'s constraints: its primary key first, then its unique constraints
 * as the schema lists them. */
export function tableConstraints(table: SchemaTable): TableConstraint[] {
  const key = table.primaryKeyColumns ?? [];
  const constraints: TableConstraint[] = [];
  if (key.length > 0) constraints.push({ kind: "primaryKey", columns: key });
  // The key is among the unique constraints, once.
  let keySeen = key.length === 0;
  for (const columns of table.uniqueConstraints) {
    if (!keySeen && sameColumns(columns, key)) {
      keySeen = true;
      continue;
    }
    constraints.push({ kind: "unique", columns });
  }
  return constraints;
}

/** What a kind of constraint is called. */
export const CONSTRAINT_LABELS: Record<ConstraintKind, string> = {
  primaryKey: "Primary key",
  unique: "Unique",
};

/** A constraint, told from the others of its table: its kind and columns. */
export const constraintKey = (constraint: TableConstraint): string =>
  `${constraint.kind}:${constraint.columns.join(",")}`;

/** Whether `column` is part of `table`'s primary key, which needs a value in
 * it. */
export const inPrimaryKey = (table: SchemaTable, column: string): boolean =>
  (table.primaryKeyColumns ?? []).includes(column);

/** Why a constraint of `kind` over `columns` can't be added to `table`, or
 * `null` when it can. */
export function constraintProblem(
  table: SchemaTable,
  kind: ConstraintKind,
  columns: readonly string[],
): string | null {
  if (columns.length === 0) return "Choose at least one column.";
  const existing = tableConstraints(table);
  if (kind === "primaryKey" && existing.some((c) => c.kind === "primaryKey")) {
    return `${tableLabel(table.name)} has a primary key already.`;
  }
  if (
    existing.some((c) => c.kind === kind && sameColumns(c.columns, columns))
  ) {
    return `${tableLabel(table.name)} has that constraint already.`;
  }
  return null;
}

// ── Following a rename ──────────────────────────────────────────────────────

/** The Data structure page's open items (`structure.expanded`, by item id)
 * once table `from` has been renamed `to`: what was open under the old name is
 * open under the new. Both are names as the app gives them. */
export function renameExpandedTable(
  expanded: Readonly<Record<string, true>>,
  from: string,
  to: string,
): Record<string, true> {
  const before = `table:${from}`;
  const after = `table:${to}`;
  const next: Record<string, true> = {};
  for (const id of Object.keys(expanded)) {
    if (id === before) next[after] = true;
    else if (id.startsWith(`${before}/`)) {
      next[`${after}${id.slice(before.length)}`] = true;
    } else next[id] = true;
  }
  return next;
}
