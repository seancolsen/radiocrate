// The structured result of a query, backed by the Arrow table DuckDB sent.
//
// A `QueryResult` keeps every column of the decoded table — hidden ones
// included, since a lineage index addresses columns positionally — and derives
// display text on demand rather than stringifying the whole result up front.
// That keeps a `relativeTime` cell fresh across repaints (it re-reads
// `Date.now()` every call) and keeps raw values around for lineage to read,
// without a second copy of anything.
//
// `QueryResult` is a *class*, not a stylistic choice: Immer never drafts or
// freezes a class instance, so a result assigned into the app store stays this
// exact object — `patchRow` can still rewrite a row in place, and a new result
// always swaps the reference the grid's subscription watches (see `setResults`
// in `stores/app/actions.ts`, and `stores/app/immer.test.ts`).
//
// A result can also be a reordered *view* of another's rows (`reordered`): the
// same table, read through a map from display row to table row. A playlist
// page shows its rows in their new order that way the moment they're dropped,
// before the write that stores the order has landed.

import * as arrow from "apache-arrow";
import type { DataType as ArrowType, Table } from "apache-arrow";
import type { AnnotationValue } from "querydown-js";
import {
  isListLikeValue,
  isListType,
  isMonthDayNanoInterval,
  readMonthDayNanoInterval,
  stringifyArrowValue,
} from "../api/query";
import {
  defaultColumnMetadata,
  resolveColumnMetadata,
  type ColumnMetadata,
} from "./columns";
import { displayText, LOCAL_TIMESTAMP, type Formatter } from "./format";
import type { ColSize } from "./fieldLayout";

/** One output column of a query: what it is, and how to read it. Columns are
 * kept in projection order — the Arrow column order — hidden ones included, so
 * a lineage index always addresses the right one. */
export interface ResultColumn {
  /** Position in the query's projection (= the Arrow column index). */
  index: number;
  meta: ColumnMetadata;
  isList: boolean;
}

/** Where a display row's values live, once a re-read has patched it in. */
interface Patch {
  table: Table;
  row: number;
}

/** A query result: the row count, every column (hidden included), and the
 * visible ones the grid lays out and paints — computed once at construction.
 * Cell text is derived on read, not precomputed. Row numbers are display rows,
 * which are the table's own unless the result is a reordered view
 * ({@link QueryResult.reordered}). */
export class QueryResult {
  readonly rowCount: number;
  readonly columns: readonly ResultColumn[];
  /** The columns the grid lays out and paints, in order (`!meta.hide`). */
  readonly visible: readonly ResultColumn[];

  private readonly table: Table;
  private readonly types: readonly (ArrowType | undefined)[];
  /** The table row each display row reads, for a reordered view; `undefined`
   * when display rows are the table's own. */
  private readonly rowMap: readonly number[] | undefined;
  /** Rows a re-read has pointed at a fresh one-row table (see `patchRow`).
   * Empty in the ordinary case; dropped wholesale when the tab re-runs. */
  private readonly patches = new Map<number, Patch>();

  constructor(
    table: Table,
    columns: readonly ResultColumn[],
    rowMap?: readonly number[],
  ) {
    this.table = table;
    this.rowMap = rowMap;
    this.rowCount = rowMap?.length ?? table.numRows;
    this.columns = columns;
    this.visible = columns.filter((c) => !c.meta.hide);
    this.types = table.schema.fields.map((f) => f.type);
  }

  /** The raw value in a cell, as Arrow gives it — what a key or a track id is
   * read from. `null`/`undefined` for a NULL cell.
   *
   * Interval columns are the one exception to "as Arrow gives it": apache-arrow
   * decodes them to garbage, so they come back as text read from the buffer
   * directly (see {@link readMonthDayNanoInterval}). */
  value(row: number, column: number): unknown {
    const patch = this.patches.get(row);
    const vector = (patch ? patch.table : this.table).getChildAt(column);
    if (!vector) return undefined;
    const index = patch ? patch.row : this.tableRow(row);
    return isMonthDayNanoInterval(this.types[column])
      ? readMonthDayNanoInterval(vector, index)
      : vector.get(index);
  }

  /** The raw value's plain string form — no formatter, prefix or suffix — what
   * a lineage key's equality filter is built from (a composite key can include
   * a typed column, e.g. a `TIMESTAMP`, whose text form has to match what the
   * compiler would emit for it). */
  keyText(row: number, column: number): string {
    return stringifyArrowValue(this.value(row, column), this.types[column]);
  }

  /** A scalar cell's display text, formatted **now**. A timestamp column with
   * no formatter of its own shows its cells in the viewer's local time; the
   * stored UTC text is {@link QueryResult.keyText}'s. */
  text(row: number, column: ResultColumn): string {
    const type = this.types[column.index];
    const raw = this.value(row, column.index);
    return displayText(
      column.meta,
      raw == null ? null : stringifyArrowValue(raw, type),
      undefined,
      fallbackFormatter(type),
    );
  }

  /** A list cell's pill texts, formatted now. */
  pills(row: number, column: ResultColumn): readonly string[] {
    const raw = this.value(row, column.index);
    if (raw == null) return [];
    const type = elementType(raw);
    const fallback = fallbackFormatter(type);
    return Array.from(raw as Iterable<unknown>, (e) =>
      displayText(
        column.meta,
        e == null ? null : stringifyArrowValue(e, type),
        undefined,
        fallback,
      ),
    );
  }

  /** A list cell's values in their plain string form — no formatter, prefix or
   * suffix, as {@link QueryResult.keyText} is to {@link QueryResult.text}. */
  rawPills(row: number, column: ResultColumn): readonly string[] {
    const raw = this.value(row, column.index);
    if (raw == null) return [];
    const type = elementType(raw);
    return Array.from(raw as Iterable<unknown>, (e) =>
      stringifyArrowValue(e, type),
    );
  }

  /** How `column`'s cells are shown, as {@link QueryResult.text} shows them:
   * its metadata, with the formatter it falls back on filled in — for whoever
   * shows the cells as plain strings, apart from this result. */
  displayMeta(column: ResultColumn): ColumnMetadata {
    const fallback = fallbackFormatter(this.types[column.index]);
    return column.meta.formatter || !fallback
      ? column.meta
      : { ...column.meta, formatter: fallback };
  }

  /** The same rows in another order: display row `i` of the new result is row
   * `order[i]` of this one. `order` lists every row once. A re-read row keeps
   * its patch at its new place. Nothing is copied: the new result reads this
   * one's table. */
  reordered(order: readonly number[]): QueryResult {
    if (
      order.length !== this.rowCount ||
      new Set(order).size !== order.length ||
      order.some((row) => !(row >= 0 && row < this.rowCount))
    ) {
      throw new Error("A reordering must list every row exactly once.");
    }
    const next = new QueryResult(
      this.table,
      this.columns,
      order.map((row) => this.tableRow(row)),
    );
    order.forEach((from, to) => {
      const patch = this.patches.get(from);
      if (patch) next.patches.set(to, patch);
    });
    return next;
  }

  /** The same rows, shown as `metas` says: what an edit that changed only a
   * query's annotations (a column's width, its formatter) comes to, with no
   * need to fetch the rows again. `metas` is every column's, positionally, as
   * {@link buildResultFromArrow} resolves them. Returns this result itself when
   * nothing would look any different. A reordered view stays reordered, and a
   * re-read row keeps its patch. */
  withMetadata(metas: readonly ColumnMetadata[]): QueryResult {
    const same = this.columns.every(
      (c, i) =>
        metas[i] !== undefined &&
        JSON.stringify(c.meta) === JSON.stringify(metas[i]),
    );
    if (same) return this;
    const next = new QueryResult(
      this.table,
      this.columns.map((c, i) => ({
        ...c,
        meta: metas[i] ?? defaultColumnMetadata(),
      })),
      this.rowMap,
    );
    for (const [row, patch] of this.patches) next.patches.set(row, patch);
    return next;
  }

  /** The table row display row `row` reads. */
  private tableRow(row: number): number {
    return this.rowMap ? this.rowMap[row] : row;
  }

  /** Re-points one row at a re-read (see `query/rowDml.ts`): from then on its
   * cells come from `table`'s row `from` instead of the run's own table.
   * Returns `false` (skipping the patch) when `table`'s projection doesn't
   * match this result's — a different column count means a different query. */
  patchRow(row: number, table: Table, from: number): boolean {
    if (table.schema.fields.length !== this.table.schema.fields.length) {
      return false;
    }
    this.patches.set(row, { table, row: from });
    return true;
  }
}

/** The visible columns' width bounds, in order — the input to the field layout.
 * Derived, not stored, so callers memoize on `(colSizes, avail, gap)`. */
export function colSizesOf(result: QueryResult): ColSize[] {
  return result.visible.map((c) => ({
    min: c.meta.min_width,
    max: c.meta.max_width,
  }));
}

/** Classifies every column of `table` (list vs. scalar) and pairs it with its
 * metadata, in Arrow column order: `metaOf(i, isList)`. Shared by
 * {@link buildResultFromArrow} and {@link buildResultFromCells}, which differ
 * only in where the metadata comes from. */
function buildResult(
  table: Table,
  metaOf: (index: number, isList: boolean) => ColumnMetadata,
): QueryResult {
  const fields = table.schema.fields;
  const rowCount = table.numRows;
  const columns: ResultColumn[] = fields.map((field, i) => {
    // Detect list columns from the Arrow type; fall back to inspecting the
    // first non-null value, since apache-arrow 18 can't classify some DuckDB
    // list types (see `isListType`). Without this, a list column decodes down
    // the scalar path and renders as bracketed text instead of pills.
    //
    // Interval columns are exempt from the value-level fallback: apache-arrow
    // decodes them to an `Int32Array`, which is iterable and so reads as
    // list-like, and a duration would render as a row of pills of nonsense.
    let isList = isListType(field.type);
    if (!isList && !isMonthDayNanoInterval(field.type)) {
      const vector = table.getChildAt(i);
      if (vector) {
        for (let r = 0; r < rowCount; r++) {
          const v = vector.get(r);
          if (v != null) {
            isList = isListLikeValue(v);
            break;
          }
        }
      }
    }
    return { index: i, meta: metaOf(i, isList), isList };
  });
  return new QueryResult(table, columns);
}

/** No columns: what a query with no attachment columns has of them. */
const NO_COLUMNS: ReadonlySet<number> = new Set();

/** Builds a {@link QueryResult} from a decoded Arrow table plus the compiler's
 * positional `columnAnnotations`. Resolves each column's metadata; every
 * column is kept (hidden ones included — see {@link QueryResult}).
 * `attachments` names the columns whose values come from attachment fields
 * only, which show thumbnails unless their annotation names a formatter —
 * a scalar one, since a list stays text (spec §11.2). */
export function buildResultFromArrow(
  table: Table,
  annotations: readonly (AnnotationValue | null)[],
  attachments: ReadonlySet<number> = NO_COLUMNS,
): QueryResult {
  return buildResult(table, (i, isList) =>
    resolveColumnMetadata(
      annotations[i] ?? null,
      !isList && attachments.has(i),
    ),
  );
}

/** `result` shown as `annotations` says, over the rows it already holds — see
 * {@link QueryResult.withMetadata}. For annotations compiled with the SQL
 * those rows came from: the columns are matched up by position, and so are
 * `attachments`, as {@link buildResultFromArrow} takes them. */
export function reannotateResult(
  result: QueryResult,
  annotations: readonly (AnnotationValue | null)[],
  attachments: ReadonlySet<number> = NO_COLUMNS,
): QueryResult {
  return result.withMetadata(
    result.columns.map((c, i) =>
      resolveColumnMetadata(
        annotations[i] ?? null,
        !c.isList && attachments.has(i),
      ),
    ),
  );
}

/** Builds a {@link QueryResult} from a real Arrow table plus already-resolved
 * metadata — the dev/test seam's fixture path (no compiler, so no annotations
 * to resolve). Otherwise identical to {@link buildResultFromArrow}, so the
 * seeded grid exercises the same decode production does. */
export function buildResultFromCells(
  table: Table,
  metas: readonly ColumnMetadata[],
): QueryResult {
  return buildResult(table, (i) => metas[i]);
}

/** Builds a {@link QueryResult} from rows of plain strings (and nulls) — what a
 * record editor query hands back (see `query/recordData.ts`), which has already
 * lost its Arrow typing on the way through. Every column comes back as a Utf8
 * vector, which is honest: display text is already all these rows are.
 *
 * `hiddenColumns` names the positions (the key columns the record picker
 * addresses a chosen row by, typically) that should occupy a column slot
 * without the grid laying one out for them — the same "kept but not shown"
 * treatment {@link QueryResult} gives every hidden column. `columns` is each
 * column's metadata, positionally, where the query's annotations said anything.
 * The column count is read off the first row; with none, the result is the same
 * empty one a real zero-row query would produce. */
export function buildResultFromStringRows(
  rows: readonly (readonly (string | null)[])[],
  hiddenColumns: readonly number[] = [],
  columns: readonly ColumnMetadata[] = [],
): QueryResult {
  const columnCount = rows[0]?.length ?? 0;
  const vectors: Record<string, arrow.Vector> = {};
  const metas: ColumnMetadata[] = [];
  for (let c = 0; c < columnCount; c++) {
    vectors[`c${c}`] = arrow.vectorFromArray(rows.map((r) => r[c] ?? null));
    const meta = columns[c] ?? defaultColumnMetadata();
    metas.push({ ...meta, hide: meta.hide || hiddenColumns.includes(c) });
  }
  return buildResultFromCells(new arrow.Table(vectors), metas);
}

/** The formatter a column of Arrow type `type` falls back on when its metadata
 * names none: a stored timestamp shows in local time. */
function fallbackFormatter(type: ArrowType | undefined): Formatter | undefined {
  return type && arrow.DataType.isTimestamp(type) ? LOCAL_TIMESTAMP : undefined;
}

/** The element type of a list cell — a sub-vector, whose own `type` it is. */
function elementType(list: unknown): ArrowType | undefined {
  return list instanceof arrow.Vector ? (list.type as ArrowType) : undefined;
}
