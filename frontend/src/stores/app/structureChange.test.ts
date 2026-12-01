import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import init, { QuerydownAnalyzer } from "querydown-js";
import {
  ddl,
  metadataComputedColumnList,
  metadataFieldList,
  sourceList,
  type ComputedColumnRow,
  type DdlOperation,
  type Source,
} from "api-client";
import { createAppStore, type AppStoreBundle } from "./index";
import { fakeEnv } from "./testEnv";
import { selectPageChangedElsewhere, selectPageTab } from "./selectors";
import { compileSavedQuery } from "../../query/compile";
import { runSql } from "../../api/query";
import { definitionToStored, emptyDefinition } from "../../query/definition";
import { fieldRefKey } from "../../query/fieldMetadata";
import { FIXTURE_SCHEMA_JSON } from "../../dev/recordFixture";
import { structureFieldId } from "../../query/structure";
import {
  removeComputedRequest,
  renameComputedRequest,
} from "../../query/structureChange/requests";

// The review of a structure change in the app store: checking stored Querydown
// against a rename or a removal, the user's choices, and what the change does
// to the store once it's made (`specs/2026-12-structure-change-codemods`).

vi.mock("api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("api-client")>();
  return {
    ...actual,
    ddl: vi.fn(() => Promise.resolve(null)),
    sourceList: vi.fn(() => Promise.resolve([])),
    folderList: vi.fn(() => Promise.resolve([])),
    presetList: vi.fn(() => Promise.resolve([])),
    presetBuiltInDefaultList: vi.fn(() => Promise.resolve([])),
    presetBuiltInDefaultSet: vi.fn(() => Promise.resolve(null)),
    settingList: vi.fn(() => Promise.resolve([])),
    sourceUpdateDefinition: vi.fn(() => Promise.resolve(null)),
    metadataFieldList: vi.fn(() => Promise.resolve([])),
    metadataTableList: vi.fn(() => Promise.resolve([])),
    metadataComputedColumnList: vi.fn(() => Promise.resolve([])),
    metadataComputedColumnSet: vi.fn(() => Promise.resolve(null)),
    metadataCustomComparisonList: vi.fn(() => Promise.resolve([])),
    metadataFieldSetVisible: vi.fn(() => Promise.resolve(null)),
    metadataFieldSetOrder: vi.fn(() => Promise.resolve(null)),
  };
});
vi.mock("../../query/querydown", () => ({
  querydownReady: vi.fn(async () => {
    const wasm = new URL(
      "../../../vendor/querydown-js/querydown_js_bg.wasm",
      import.meta.url,
    );
    await init({ module_or_path: readFileSync(wasm) });
  }),
  querydownLoaded: vi.fn(() => true),
  analyzerFor: vi.fn((json: string) => new QuerydownAnalyzer(json)),
}));
vi.mock("../../query/compile", () => ({
  compileSavedQuery: vi.fn(() => ({
    sql: "select 1",
    columnAnnotations: [],
    queryAnnotation: null,
  })),
  compilePlaylist: vi.fn(() => ({
    sql: "select 2",
    columnAnnotations: [],
    queryAnnotation: null,
  })),
}));
vi.mock("../../api/query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/query")>();
  return {
    ...actual,
    runSql: vi.fn(() => Promise.resolve({})),
    runSqlScalar: vi.fn(() => Promise.resolve(FIXTURE_SCHEMA_JSON)),
  };
});
vi.mock("../../query/result", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../query/result")>();
  return {
    ...actual,
    buildResultFromArrow: vi.fn(() =>
      actual.buildResultFromStringRows([["r"]]),
    ),
  };
});
vi.mock("../../query/lineage", () => ({
  analyzeColumnSources: vi.fn(),
  trackIdColumn: vi.fn(() => undefined),
  recordKeyColumns: vi.fn(() => []),
}));

function querySource(id: string, name: string, display: string): Source {
  const def = emptyDefinition();
  def.base = "track";
  def.display = { custom: display };
  return {
    id,
    kind: "query",
    name,
    createdAt: 1,
    modifiedAt: 1,
    lastPlay: 1,
    definition: definitionToStored(def),
    parent: null,
    position: 0,
    queryId: `${id}-q`,
    playlistId: null,
  };
}

const computed = (name: string, expression: string): ComputedColumnRow => ({
  schemaName: "main",
  tableName: "track",
  name,
  expression,
});

/** What page `t` shows by its own display text, `saved` or working. */
function customDisplay(
  t: ReturnType<typeof selectPageTab>,
  which: "live" | "saved",
): string | undefined {
  if (t?.kind !== "query") return undefined;
  const display = t[which].display;
  return "custom" in display ? display.custom : undefined;
}

/** Lets every promise and timer the store has started run out. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("a structure change", () => {
  let bundle: AppStoreBundle;
  const get = () => bundle.store.getState();
  const pending = () => get().structureChange;

  beforeEach(async () => {
    vi.mocked(ddl).mockReset().mockResolvedValue(null);
    vi.mocked(runSql).mockClear();
    vi.mocked(compileSavedQuery).mockClear();
    vi.mocked(metadataComputedColumnList).mockClear();
    bundle = createAppStore(fakeEnv());
    bundle.actions.setSchemaJson(FIXTURE_SCHEMA_JSON);
    // The user's computed columns: `bpm2` uses `bpm1`, which one query shows.
    vi.mocked(metadataComputedColumnList).mockResolvedValueOnce([
      computed("bpm1", "title|length"),
      computed("bpm2", "bpm1 * 2"),
      computed("lonely", "year"),
    ]);
    await bundle.actions.loadComputedColumns();
    vi.mocked(sourceList).mockResolvedValue([
      querySource("q1", "Shows bpm1", "$title $bpm1"),
    ]);
    await bundle.actions.loadSources();
  });
  afterEach(() => bundle.dispose());

  /** Asks for `request`, and waits for its check. `applied` is what the
   * request resolves. */
  const request = async (r: {
    change: Parameters<typeof bundle.actions.requestStructureChange>[0];
    operations: DdlOperation[];
  }) => {
    const applied = bundle.actions.requestStructureChange(
      r.change,
      r.operations,
    );
    expect(pending()?.status).toBe("checking");
    // The check works a few pieces at a time, handing the thread back.
    await vi.waitFor(
      () => expect(pending()?.status ?? "done").not.toBe("checking"),
      { timeout: 10_000 },
    );
    await settle();
    // Wrapped: a promise returned from here would be waited for.
    return { applied };
  };

  it("renames at once when nothing refers to what's renamed", async () => {
    const field = { computedColumn: "lonely" };
    bundle.actions.setFieldHidden("track", field, true);
    bundle.actions.revealStructureItem(structureFieldId("track", field));
    const r = renameComputedRequest(
      get().schema.allTables,
      get().computedColumns.data,
      "track",
      "lonely",
      "solo",
    );
    const { applied } = await request(r!);
    expect(await applied).toBe(true);
    expect(ddl).toHaveBeenCalledWith({
      operations: [
        {
          op: "renameComputedColumn",
          schemaName: "main",
          tableName: "track",
          name: "lonely",
          newName: "solo",
        },
      ],
    });
    expect(pending()).toBeNull();
    // Renamed here too, what's customized about its field and what's open
    // on the Data structure page with it.
    const names = get().computedColumns.data.map((row) => row.name);
    expect(names).toContain("solo");
    expect(names).not.toContain("lonely");
    const metadata = get().fieldMetadata.data.track;
    expect(metadata?.[fieldRefKey({ computedColumn: "solo" })]?.visible).toBe(
      false,
    );
    const open = structureFieldId("track", { computedColumn: "solo" });
    expect(get().structure.expanded[open]).toBe(true);
    expect(get().structure.reveal).toBe(open);
    // Nothing needed reading again.
    expect(metadataFieldList).not.toHaveBeenCalled();
  });

  it("waits for the user to confirm a removal, even one nothing refers to", async () => {
    const { applied } = await request(removeComputedRequest("track", "lonely"));
    expect(pending()?.status).toBe("ready");
    expect(pending()?.plan?.root.lines).toEqual([]);
    expect(pending()?.plan?.checkedCount).toBeGreaterThan(0);
    expect(ddl).not.toHaveBeenCalled();

    bundle.actions.cancelStructureChange();
    expect(pending()).toBeNull();
    expect(await applied).toBe(false);
  });

  it("works the plan out again as a remedy is ticked", async () => {
    await request(removeComputedRequest("track", "bpm1"));
    const broken = pending()?.plan?.root.lines.find(
      (line) => line.kind === "broken",
    );
    expect(broken?.dependent.id).toBe("computed:track/bpm2");
    expect(broken?.kind === "broken" && broken.chosen).toBe(false);

    bundle.actions.setStructureChangeChoice("computed:track/bpm2", true);
    expect(pending()?.chosen).toEqual(["computed:track/bpm2"]);
    const ticked = pending()?.plan?.root.lines.find(
      (line) => line.dependent.id === "computed:track/bpm2",
    );
    expect(ticked?.kind === "broken" && ticked.chosen).toBe(true);
    expect(pending()?.plan?.effects.operations).toEqual([
      {
        op: "dropComputedColumn",
        schemaName: "main",
        tableName: "track",
        name: "bpm2",
      },
    ]);

    bundle.actions.setStructureChangeChoice("computed:track/bpm2", false);
    expect(pending()?.plan?.effects.operations).toEqual([]);
  });

  it("sends the plan's removals and rewrites, then the change", async () => {
    await request(removeComputedRequest("track", "bpm1"));
    bundle.actions.setStructureChangeChoice("computed:track/bpm2", true);
    await bundle.actions.confirmStructureChange();
    expect(ddl).toHaveBeenCalledTimes(1);
    const [params] = vi.mocked(ddl).mock.calls[0];
    expect(params.operations.map((op) => op.op)).toEqual([
      "dropComputedColumn",
      "dropComputedColumn",
    ]);
    expect(params.operations.map((op) => "name" in op && op.name)).toEqual([
      "bpm2",
      "bpm1",
    ]);
    // The query that shows `bpm1` stops showing it.
    expect(params.rewrites).toEqual([
      {
        kind: "queryDefinition",
        id: "q1",
        definition: expect.stringContaining(
          '"display":{"custom":"$title"}',
        ) as string,
      },
    ]);
    expect(pending()).toBeNull();
    expect(get().computedColumns.data.map((row) => row.name)).toEqual([
      "lonely",
    ]);
  });

  it("gives open pages their new definitions without running them", async () => {
    bundle.actions.openTab(get().sources.data[0]);
    bundle.actions.runQuery("q1");
    await settle();
    expect(runSql).toHaveBeenCalledTimes(1);
    vi.mocked(compileSavedQuery).mockReturnValue({
      sql: "select changed",
      columnAnnotations: [],
      queryAnnotation: null,
    });

    await request({
      change: {
        kind: "rename",
        target: { kind: "computedColumn", table: "track", name: "bpm1" },
        newName: "tempo",
      },
      operations: [
        {
          op: "renameComputedColumn",
          schemaName: "main",
          tableName: "track",
          name: "bpm1",
          newName: "tempo",
        },
      ],
    });
    // A rename that rewrites something is reviewed first.
    expect(pending()?.status).toBe("ready");
    expect(ddl).not.toHaveBeenCalled();
    await bundle.actions.confirmStructureChange();

    const t = selectPageTab(get(), "q1");
    expect(customDisplay(t, "live")).toBe("$title $tempo");
    expect(customDisplay(t, "saved")).toBe("$title $tempo");
    expect(get().sources.data[0].definition).toContain("$title $tempo");
    // Not run again: marked out of date instead.
    expect(runSql).toHaveBeenCalledTimes(1);
    expect(selectPageChangedElsewhere(get(), "q1")).toBe(true);
    // One undoable step.
    bundle.actions.undo("q1");
    const undone = selectPageTab(get(), "q1");
    expect(customDisplay(undone, "live")).toBe("$title $bpm1");
  });

  it("keeps the review up, saying why, when the change is refused", async () => {
    bundle.actions.openTab(get().sources.data[0]);
    vi.mocked(ddl).mockRejectedValue(new Error("The name is taken"));
    const applied = bundle.actions.requestStructureChange(
      {
        kind: "rename",
        target: { kind: "computedColumn", table: "track", name: "bpm1" },
        newName: "tempo",
      },
      [
        {
          op: "renameComputedColumn",
          schemaName: "main",
          tableName: "track",
          name: "bpm1",
          newName: "tempo",
        },
      ],
    );
    await vi.waitFor(
      () => expect(pending()?.status ?? "done").not.toBe("checking"),
      { timeout: 10_000 },
    );
    await bundle.actions.confirmStructureChange();
    expect(pending()?.status).toBe("ready");
    expect(pending()?.error).toBe("The name is taken");
    expect(get().computedColumns.data.map((row) => row.name)).toContain("bpm1");
    const t = selectPageTab(get(), "q1");
    expect(customDisplay(t, "live")).toBe("$title $bpm1");
    bundle.actions.cancelStructureChange();
    expect(await applied).toBe(false);
  });

  it("says how far the check has got, and stops it when cancelled", async () => {
    const applied = bundle.actions.requestStructureChange(
      {
        kind: "remove",
        target: { kind: "column", table: "track", column: "title" },
      },
      [
        {
          op: "dropColumn",
          schemaName: "main",
          tableName: "track",
          columnName: "title",
        },
      ],
    );
    expect(pending()?.progress).toBeNull();
    await vi.waitFor(() => expect(pending()?.progress).not.toBeNull(), {
      timeout: 10_000,
    });
    const { total } = pending()!.progress!;
    expect(total).toBeGreaterThan(0);
    bundle.actions.cancelStructureChange();
    expect(await applied).toBe(false);
    await settle();
    expect(pending()).toBeNull();
    expect(ddl).not.toHaveBeenCalled();
  });
});
