// The structure changes the app offers, as `requestStructureChange` takes
// them: what's renamed or removed, and the `ddl` operation that makes the
// change itself (the plan adds what it rewrites and removes along with it).

import type {
  ComputedColumnRow,
  CustomComparisonRow,
  DdlOperation,
} from "api-client";
import {
  availableComputedName,
  builtInExpression,
  findComputedRow,
  takenComputedNames,
} from "../computedColumns";
import {
  availableComparisonName,
  builtInComparison,
  findComparisonRow,
  takenComparisonNames,
} from "../customComparisons";
import { tableRef, type SchemaTable } from "../schema";
import type { StructureChange } from "./types";

/** A change, and the operations that make it. */
export interface StructureRequest {
  change: StructureChange;
  operations: DdlOperation[];
}

export function renameTableRequest(
  table: string,
  newName: string,
): StructureRequest {
  return {
    change: { kind: "rename", target: { kind: "table", table }, newName },
    operations: [{ op: "renameTable", ...tableRef(table), newName }],
  };
}

export function dropTableRequest(table: string): StructureRequest {
  return {
    change: { kind: "remove", target: { kind: "table", table } },
    operations: [{ op: "dropTable", ...tableRef(table) }],
  };
}

/** A column's edit that renames it: the rename, with the edit's other
 * operations (`columnChangeOperations`), all of them sent together. `null`
 * when the edit renames nothing. */
export function columnEditRequest(
  table: string,
  column: string,
  operations: readonly DdlOperation[],
): StructureRequest | null {
  const rename = operations.find((op) => op.op === "renameColumn");
  if (rename?.op !== "renameColumn") return null;
  return {
    change: {
      kind: "rename",
      target: { kind: "column", table, column },
      newName: rename.newName,
    },
    operations: [...operations],
  };
}

export function dropColumnRequest(
  table: string,
  column: string,
): StructureRequest {
  return {
    change: { kind: "remove", target: { kind: "column", table, column } },
    operations: [{ op: "dropColumn", ...tableRef(table), columnName: column }],
  };
}

/** The rename of one of the user's computed columns for what they `typed`,
 * made into a name a query can say that nothing else on the table has
 * (`availableComputedName`). `null` when there's nothing to rename: a blank
 * name, the name it has, or one of the app's own, whose name is fixed. */
export function renameComputedRequest(
  tables: readonly SchemaTable[],
  rows: readonly ComputedColumnRow[],
  table: string,
  name: string,
  typed: string,
): StructureRequest | null {
  if (
    typed.trim() === "" ||
    builtInExpression(table, name) !== null ||
    !findComputedRow(rows, table, name)
  ) {
    return null;
  }
  const newName = availableComputedName(
    typed,
    takenComputedNames(tables, rows, table, name),
  );
  if (newName === name) return null;
  return {
    change: {
      kind: "rename",
      target: { kind: "computedColumn", table, name },
      newName,
    },
    operations: [
      { op: "renameComputedColumn", ...tableRef(table), name, newName },
    ],
  };
}

export function removeComputedRequest(
  table: string,
  name: string,
): StructureRequest {
  return {
    change: {
      kind: "remove",
      target: { kind: "computedColumn", table, name },
    },
    operations: [{ op: "dropComputedColumn", ...tableRef(table), name }],
  };
}

/** {@link renameComputedRequest} for one of the user's custom comparisons. */
export function renameComparisonRequest(
  rows: readonly CustomComparisonRow[],
  table: string,
  name: string,
  typed: string,
): StructureRequest | null {
  if (
    typed.trim() === "" ||
    builtInComparison(table, name) !== null ||
    !findComparisonRow(rows, table, name)
  ) {
    return null;
  }
  const newName = availableComparisonName(
    typed,
    takenComparisonNames(rows, table, name),
  );
  if (newName === name) return null;
  return {
    change: {
      kind: "rename",
      target: { kind: "customComparison", table, name },
      newName,
    },
    operations: [
      { op: "renameCustomComparison", ...tableRef(table), name, newName },
    ],
  };
}

export function removeComparisonRequest(
  table: string,
  name: string,
): StructureRequest {
  return {
    change: {
      kind: "remove",
      target: { kind: "customComparison", table, name },
    },
    operations: [{ op: "dropCustomComparison", ...tableRef(table), name }],
  };
}
