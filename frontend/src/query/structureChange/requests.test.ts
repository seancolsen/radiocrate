import { describe, expect, it } from "vitest";
import type { ComputedColumnRow, CustomComparisonRow } from "api-client";
import { FIXTURE_SCHEMA_JSON } from "../../dev/recordFixture";
import { readSchemaTables } from "../schema";
import {
  columnEditRequest,
  renameComparisonRequest,
  renameComputedRequest,
} from "./requests";

const TABLES = readSchemaTables(FIXTURE_SCHEMA_JSON).allTables;

const computed = (name: string, expression = ""): ComputedColumnRow => ({
  schemaName: "main",
  tableName: "album",
  name,
  expression,
});

const comparison = (name: string): CustomComparisonRow => ({
  schemaName: "main",
  tableName: "album",
  name,
  expression: "",
});

describe("a computed column's rename", () => {
  const rows = [computed("decade"), computed("era")];
  const newName = (name: string, typed: string) => {
    const request = renameComputedRequest(TABLES, rows, "album", name, typed);
    return request?.change.kind === "rename" ? request.change.newName : null;
  };

  it("is made legal and free", () => {
    expect(newName("decade", "era")).toBe("era_2");
    expect(newName("decade", "the era")).toBe("the_era");
    // A change of case alone is still the column's own name to take.
    expect(newName("decade", "Decade")).toBe("Decade");
    expect(
      renameComputedRequest(TABLES, rows, "album", "decade", "era 2")
        ?.operations,
    ).toEqual([
      {
        op: "renameComputedColumn",
        schemaName: "main",
        tableName: "album",
        name: "decade",
        newName: "era_2",
      },
    ]);
  });

  it("is nothing for a blank name, the same name, or one of the app's own", () => {
    expect(newName("decade", "  ")).toBeNull();
    expect(newName("decade", "decade")).toBeNull();
    const year: ComputedColumnRow = {
      schemaName: "main",
      tableName: "track",
      name: "year",
      expression: "1999",
    };
    expect(
      renameComputedRequest(TABLES, [year], "track", "year", "y"),
    ).toBeNull();
  });
});

describe("a custom comparison's rename", () => {
  it("is made legal and free, and never of the app's own", () => {
    const rows = [comparison("label"), comparison("imprint")];
    const request = renameComparisonRequest(rows, "album", "label", "imprint");
    expect(request?.change).toEqual({
      kind: "rename",
      target: { kind: "customComparison", table: "album", name: "label" },
      newName: "imprint_2",
    });
    expect(
      renameComparisonRequest(rows, "track", "artist", "credited"),
    ).toBeNull();
  });
});

describe("a column's edit", () => {
  it("is a rename when it renames the column, with its other changes", () => {
    const at = {
      schemaName: "main",
      tableName: "concert",
      columnName: "seats",
    };
    const operations = [
      { op: "setColumnNotNull" as const, ...at, notNull: false },
      { op: "renameColumn" as const, ...at, newName: "capacity" },
    ];
    expect(columnEditRequest("concert", "seats", operations)).toEqual({
      change: {
        kind: "rename",
        target: { kind: "column", table: "concert", column: "seats" },
        newName: "capacity",
      },
      operations,
    });
    expect(
      columnEditRequest("concert", "seats", operations.slice(0, 1)),
    ).toBeNull();
  });
});
