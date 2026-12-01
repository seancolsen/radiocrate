import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ddl,
  metadataComputedColumnList,
  metadataFieldList,
  metadataTableList,
  presetList,
  tableSummarize,
  type DdlOperation,
} from "api-client";
import { createAppStore } from "./index";
import { fakeEnv } from "./testEnv";
import { runSqlScalar } from "../../api/query";
import { fetchContextualQueries } from "../../api/contextualQuery";

// Changing the database's structure from the app store: `runDdl` sends the
// operations, and reads again whatever they changed.

vi.mock("api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("api-client")>();
  return {
    ...actual,
    ddl: vi.fn(() => Promise.resolve(null)),
    presetList: vi.fn(() => Promise.resolve([])),
    presetBuiltInDefaultList: vi.fn(() => Promise.resolve([])),
    presetBuiltInDefaultSet: vi.fn(() => Promise.resolve(null)),
    metadataFieldList: vi.fn(() => Promise.resolve([])),
    metadataTableList: vi.fn(() => Promise.resolve([])),
    metadataComputedColumnList: vi.fn(() => Promise.resolve([])),
    metadataCustomComparisonList: vi.fn(() => Promise.resolve([])),
    tableSummarize: vi.fn(() => Promise.resolve([])),
  };
});
vi.mock("../../api/query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/query")>();
  return { ...actual, runSql: vi.fn(), runSqlScalar: vi.fn() };
});
vi.mock("../../api/contextualQuery", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../api/contextualQuery")>();
  return {
    ...actual,
    fetchContextualQueries: vi.fn(() => Promise.resolve([])),
  };
});

/** An introspection document with one table of the user's. */
const schemaWith = (table: string): string =>
  JSON.stringify({
    tables: [
      {
        name: table,
        unique_constraints: [["id"]],
        primary_key: ["id"],
        columns: [{ name: "id", type: "UUID", nullable: false }],
      },
    ],
    links: [],
  });

const CREATE: DdlOperation = {
  op: "createTable",
  schemaName: "main",
  tableName: "concert",
};

beforeEach(() => {
  vi.mocked(ddl).mockReset().mockResolvedValue(null);
  vi.mocked(runSqlScalar).mockReset().mockResolvedValue(schemaWith("concert"));
  for (const read of [
    presetList,
    metadataFieldList,
    metadataTableList,
    metadataComputedColumnList,
    tableSummarize,
    fetchContextualQueries,
  ]) {
    vi.mocked(read).mockClear();
  }
});

describe("runDdl", () => {
  it("makes the change, then reads the schema again", async () => {
    const { store, actions } = createAppStore(fakeEnv());
    expect(await actions.runDdl([CREATE])).toBeNull();
    expect(ddl).toHaveBeenCalledWith({ operations: [CREATE] });
    expect(store.getState().schema.tables.map((t) => t.name)).toEqual([
      "concert",
    ]);
    // A new table changes none of the lists that name tables.
    expect(metadataFieldList).not.toHaveBeenCalled();
    expect(presetList).not.toHaveBeenCalled();
  });

  it("hands back why a change was refused, and reads nothing again", async () => {
    vi.mocked(ddl).mockRejectedValue(
      new Error("RadioCrate relies on the table track"),
    );
    const { store, actions } = createAppStore(fakeEnv());
    expect(await actions.runDdl([CREATE])).toBe(
      "RadioCrate relies on the table track",
    );
    expect(runSqlScalar).not.toHaveBeenCalled();
    // The dialog that asked shows the reason: the error bar stays down.
    actions.reportRpcFailure("ddl", new Error("x"));
    expect(store.getState().rpcError).toBeNull();
  });

  it("sends nothing for no change", async () => {
    const { actions } = createAppStore(fakeEnv());
    expect(await actions.runDdl([])).toBeNull();
    expect(ddl).not.toHaveBeenCalled();
  });

  it("reads the field settings again after a column is renamed", async () => {
    const { actions } = createAppStore(fakeEnv());
    await actions.runDdl([
      {
        op: "renameColumn",
        schemaName: "main",
        tableName: "concert",
        columnName: "venue",
        newName: "place",
      },
    ]);
    expect(metadataFieldList).toHaveBeenCalledTimes(1);
    expect(metadataTableList).not.toHaveBeenCalled();
    expect(presetList).not.toHaveBeenCalled();
  });

  it("reads every list that names a table after one is renamed", async () => {
    vi.mocked(runSqlScalar).mockResolvedValue(schemaWith("gig"));
    const { store, actions } = createAppStore(fakeEnv());
    actions.setStructureExpanded(
      ["table:concert", "table:concert/fields", "table:artist"],
      true,
    );
    await actions.runDdl([
      {
        op: "renameTable",
        schemaName: "main",
        tableName: "concert",
        newName: "gig",
      },
    ]);
    for (const read of [
      metadataFieldList,
      metadataTableList,
      metadataComputedColumnList,
      fetchContextualQueries,
      presetList,
    ]) {
      expect(read).toHaveBeenCalledTimes(1);
    }
    // What was open under the old name is open under the new.
    const { expanded } = store.getState().structure;
    expect(expanded["table:gig"]).toBe(true);
    expect(expanded["table:gig/fields"]).toBe(true);
    expect(expanded["table:concert"]).toBeUndefined();
    expect(expanded["table:artist"]).toBe(true);
  });

  it("reads the statistics again once the page has read them", async () => {
    const { actions } = createAppStore(fakeEnv());
    await actions.runDdl([CREATE]);
    expect(tableSummarize).not.toHaveBeenCalled();
    await actions.loadTableSummaries();
    await actions.runDdl([CREATE]);
    expect(tableSummarize).toHaveBeenCalledTimes(2);
  });
});

describe("the schema dialog", () => {
  it("opens on what it's asked about, and closes", () => {
    const { store, actions } = createAppStore(fakeEnv());
    actions.openSchemaDialog({ kind: "editColumn", table: "t", column: "c" });
    expect(store.getState().schemaDialog).toEqual({
      kind: "editColumn",
      table: "t",
      column: "c",
    });
    actions.closeSchemaDialog();
    expect(store.getState().schemaDialog).toBeNull();
  });
});
