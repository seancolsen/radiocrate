// Running a record editor query: Querydown sections → SQL → the query API →
// plain string cells, and what the query's annotations say about showing them.
// The compile and the Arrow decode both live here so the form model deals only in
// rows of strings.
//
// The runner is swappable ({@link setRecordQueryRunner}) — a dev/test seam in the
// spirit of the store's `setResults`, letting the seeded harness render a form
// with canned data and no backend.

import { compile_sections, is_querydown_error } from "querydown-js";
import { runSql } from "../api/query";
import type { ColumnMetadata } from "./columns";
import { querydownReady } from "./querydown";
import { querydownTableName } from "./schema";
import type { RecordQuery } from "./recordForm";
import { buildResultFromArrow, type QueryResult } from "./result";

/** A query's cells as strings, row-major; `null` for a NULL cell. Columns are
 * positional — the caller knows what it asked for, in what order. */
export type RecordRows = readonly (readonly (string | null)[])[];

/** A query's cells, and how each column is to be shown: positional, like the
 * cells. A column the query didn't annotate has its defaults — and a timestamp
 * column with no formatter, the one that shows it in local time (the cells
 * themselves are stored text, UTC). */
export interface RecordResult {
  rows: RecordRows;
  columns: readonly ColumnMetadata[];
}

/** A decoded table's cells as strings, in the plain form a key is read in: no
 * formatter, prefix or suffix, which are for whoever ends up showing them. */
export function recordRowsOf(result: QueryResult): RecordRows {
  const rows: (string | null)[][] = [];
  for (let r = 0; r < result.rowCount; r++) {
    rows.push(
      result.columns.map(({ index }) =>
        result.value(r, index) == null ? null : result.keyText(r, index),
      ),
    );
  }
  return rows;
}

/** Runs one record query against the backend: compiles its sections to SQL,
 * executes it, and reads the Arrow table out as strings. */
async function runViaApi(
  query: RecordQuery,
  schemaJson: string,
): Promise<RecordResult> {
  await querydownReady();
  const { sql, columnAnnotations } = compile_sections(
    schemaJson,
    "duckdb",
    // A table of another schema goes as its path (`/app/playlist` → `["app",
    // "playlist"]`), which is how the compiler takes a base.
    querydownTableName(query.base),
    query.definitions ?? "",
    query.filter,
    query.sort,
    query.display,
    { limit: query.limit ?? null, offset: query.offset ?? null },
  );
  const result = buildResultFromArrow(await runSql(sql), columnAnnotations);
  return {
    rows: recordRowsOf(result),
    // With the formatter a timestamp column falls back on, so a preview shows
    // the rows' stored (UTC) timestamps in local time, as the grid does.
    columns: result.columns.map((column) => result.displayMeta(column)),
  };
}

let runner: (query: RecordQuery, schemaJson: string) => Promise<RecordResult> =
  runViaApi;

/** Runs a record query through whatever runner is installed, for its data. */
export async function runRecordQuery(
  query: RecordQuery,
  schemaJson: string,
): Promise<RecordRows> {
  return (await runner(query, schemaJson)).rows;
}

/** Runs a record query whose rows will be shown to the user, so how to show them
 * comes too. */
export function runDisplayQuery(
  query: RecordQuery,
  schemaJson: string,
): Promise<RecordResult> {
  return runner(query, schemaJson);
}

/** Whether a failed query never reached the database, its Querydown not compiling. */
export function isCompileError(err: unknown): boolean {
  return is_querydown_error(err);
}

/** Whether a failed query never reached the database because of what it
 * displays: the compiler's complaint is about its display section. */
export function isDisplayCompileError(err: unknown): boolean {
  return is_querydown_error(err) && err.section === "display";
}

/** What a failed query's Querydown got wrong, in the compiler's words, without
 * the place it gives — a line and column of text the app put together, which
 * is nowhere the user can look. Undefined for any other failure. */
export function compileErrorReason(err: unknown): string | undefined {
  return is_querydown_error(err) ? err.reason : undefined;
}

/** Replaces the runner (dev/test seam — see the module note). */
export function setRecordQueryRunner(
  fn: (query: RecordQuery, schemaJson: string) => Promise<RecordResult>,
): void {
  runner = fn;
}
