// What's locked: the tables and columns RadioCrate relies on, which it won't
// rename, alter or drop. The list is the backend's (`api_schema::locked`),
// generated into the API client; this reads it by the names the app gives
// tables (`qualifiedTableName`).
//
// Whatever isn't on the list is the user's own, however it came to be there: a
// table or a column made from outside the app is as much theirs as one made
// here. A locked table doesn't lock what's in it, so a column the user adds to
// `track` is theirs to change.
//
// The server checks every change against the same list. This is what keeps
// the app from offering what would be refused, and draws the locks.

import { LOCKED_TABLES, type LockedTable } from "api-client";
import { CURRENT_SCHEMA, qualifiedTableName } from "./schema";

const BY_TABLE: ReadonlyMap<string, LockedTable> = new Map(
  LOCKED_TABLES.map((entry) => [
    qualifiedTableName(entry.schema, entry.table),
    entry,
  ]),
);

/** The schemas the app keeps its own records in (`app`, `metadata`,
 * `settings`, `meta`): every schema but the current one that holds a locked
 * table. */
const APP_SCHEMAS: ReadonlySet<string> = new Set(
  LOCKED_TABLES.map((entry) => entry.schema).filter(
    (schema) => schema !== CURRENT_SCHEMA,
  ),
);

/** Whether `schema` is one the app keeps its own records in, as opposed to
 * `main`, where the music is and the user's tables go beside it, and to a
 * schema of the user's own. Nothing stops a table being made there, but the
 * app doesn't offer to: it's the app's bookkeeping, not a place for the
 * user's data. */
export const isAppSchema = (schema: string): boolean => APP_SCHEMAS.has(schema);

/** Whether `table` is locked: the app relies on it, so it can't be renamed or
 * deleted. Its columns are locked one by one ({@link isColumnLocked}). */
export const isTableLocked = (table: string): boolean => BY_TABLE.has(table);

/** Whether `column` of `table` is locked: the app relies on it, so it can't be
 * renamed, altered or deleted. */
export const isColumnLocked = (table: string, column: string): boolean =>
  BY_TABLE.get(table)?.columns.includes(column) ?? false;

/** Whether a constraint on `table` is locked. One that covers a locked column
 * is: it's part of what the app expects of that column. So is the primary key
 * of a locked table, which is what the app tells its records apart by. */
export function isConstraintLocked(
  table: string,
  constraint: { kind: "primaryKey" | "unique"; columns: readonly string[] },
): boolean {
  return (
    (constraint.kind === "primaryKey" && isTableLocked(table)) ||
    constraint.columns.some((column) => isColumnLocked(table, column))
  );
}

/** Why a locked table's name and existence aren't the user's to change, for
 * the lock beside it to say. */
export const LOCKED_TABLE_NOTE =
  "RadioCrate relies on this table, so it can't be renamed or deleted";

/** The same for a locked column. */
export const LOCKED_COLUMN_NOTE =
  "RadioCrate relies on this column, so it can't be changed or deleted";

/** The same for a locked constraint. */
export const LOCKED_CONSTRAINT_NOTE =
  "RadioCrate relies on this constraint, so it can't be removed";
