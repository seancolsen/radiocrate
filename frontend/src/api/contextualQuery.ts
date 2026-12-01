// Reading and writing the `contextual_query` table. Like a playlist's entries
// (`api/playlist.ts`), its rows are read as raw SQL and written through `dml`:
// one table's rows need no Querydown, and the writes no RPC methods of their own.

import { dml, type DmlResult, type JsonValue } from "api-client";
import type {
  ContextualQuery,
  ContextualQueryRow,
} from "../query/contextualQuery";
import { definitionFromStored, definitionToStored } from "../query/definition";
import { APP_TABLES } from "../query/appTables";
import { dmlTable } from "../query/schema";
import { runSql, runSqlScalar } from "./query";

/** The table, as SQL names it, and as DML does: in the `metadata` schema. */
const TABLE_SQL = "metadata.contextual_query";
const TABLE = dmlTable(APP_TABLES.contextualQuery);

/** Every row of the table, of every table: the user's own contextual queries,
 * and their overrides of the app's (`builtIns/contextualQueries.ts`), as
 * stored. */
export async function fetchContextualQueries(): Promise<ContextualQueryRow[]> {
  const table = await runSql(
    `select id::text as id, table_name, name, query ` +
      `from ${TABLE_SQL} order by table_name, name, id;`,
  );
  const column = (name: string) => table.getChild(name);
  const rows: ContextualQueryRow[] = [];
  for (let row = 0; row < table.numRows; row++) {
    const name: unknown = column("name")?.get(row);
    const query: unknown = column("query")?.get(row);
    rows.push({
      id: String(column("id")?.get(row)),
      tableName: String(column("table_name")?.get(row)),
      name: typeof name === "string" ? name : null,
      definition:
        typeof query === "string" ? definitionFromStored(query) : null,
    });
  }
  return rows;
}

/** One write to one contextual query, as a `dml` request of its own. */
function write(
  operation:
    | { operation: "insert"; values: Record<string, JsonValue> }
    | { operation: "update"; id: string; values: Record<string, JsonValue> }
    | { operation: "delete"; id: string },
): Promise<DmlResult> {
  const op =
    operation.operation === "insert"
      ? { operation: "insert" as const, values: operation.values }
      : operation.operation === "update"
        ? {
            operation: "update" as const,
            where: { id: operation.id },
            values: operation.values,
          }
        : { operation: "delete" as const, where: { id: operation.id } };
  return dml({ operations: [{ ...op, id: "op1", ...TABLE }] });
}

export function insertContextualQuery(
  query: Pick<ContextualQuery, "id" | "tableName" | "name" | "definition">,
): Promise<DmlResult> {
  return write({
    operation: "insert",
    values: {
      id: query.id,
      table_name: query.tableName,
      name: query.name,
      query: definitionToStored(query.definition),
    },
  });
}

export function renameContextualQuery(
  id: string,
  name: string,
): Promise<DmlResult> {
  return write({ operation: "update", id, values: { name } });
}

export function writeContextualQueryDefinition(
  query: Pick<ContextualQuery, "id" | "definition">,
): Promise<DmlResult> {
  return write({
    operation: "update",
    id: query.id,
    values: { query: definitionToStored(query.definition) },
  });
}

export function deleteContextualQuery(id: string): Promise<DmlResult> {
  return write({ operation: "delete", id });
}

/** Whether the table holds a row with id `id`. */
async function isStored(id: string): Promise<boolean> {
  // Only ever one of the app's ids, but it goes into the SQL as text.
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error(`Not an id: ${id}`);
  return (
    (await runSqlScalar(
      `select count(*) from ${TABLE_SQL} where id = '${id}'::uuid;`,
    )) !== "0"
  );
}

/** Stores `row` as the user's override of one of the app's contextual
 * queries, or with null, deletes the override, if there's one. Whether one is
 * stored is read as the write goes out, not as it's asked for, so a write
 * held back (`saves.defer`) and one sent at once can come in either order:
 * the first to go makes the row (an insert), and the next updates it. */
export async function putContextualQueryOverride(
  id: string,
  row: ContextualQueryRow | null,
): Promise<DmlResult | null> {
  const stored = await isStored(id);
  if (row === null) {
    return stored ? write({ operation: "delete", id }) : null;
  }
  const values = {
    name: row.name,
    query: row.definition && definitionToStored(row.definition),
  };
  return stored
    ? write({ operation: "update", id, values })
    : write({
        operation: "insert",
        values: { id, table_name: row.tableName, ...values },
      });
}
