import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createAppStore,
  IDLE_PLAYBACK,
  presetUsageLabel,
  presetUsers,
  selectEffectivePresets,
  selectPreset,
  selectPresetsFor,
  selectPresetUnsaved,
  selectRangeOrigin,
  STRUCTURE_TAB_ID,
  LOG_TAB_ID,
  type AppStoreBundle,
  type PreparedStep,
} from "./index";
import { FakePlayer, fakeEnv } from "./testEnv";
import { TOAST_MS } from "./actions";
import { buildResultFromStringRows } from "../../query/result";
import {
  comparisonPath,
  computedColumnPath,
  DEFAULT_EXPANDED,
  defaultFields,
  PRELUDE_ITEM,
  presetItemId,
  presetSectionPath,
  tableSettingPath,
} from "../../query/structure";
import {
  FIXTURE_ATTACHMENT_SCHEMA_JSON,
  FIXTURE_OWN_SCHEMA_JSON,
  FIXTURE_SCHEMA_JSON,
} from "../../dev/recordFixture";
import { PLAYLIST_SOURCE } from "../../dev/fixtures";
import { castDraft } from "immer";
import {
  cloneDefinition,
  definitionToStored,
  type QueryDefinition,
} from "../../query/definition";

// `settingSet`/`settingDelete`/`dml`, the query-tree writes and the preset writes are the only
// api-client calls the tests below exercise directly; every other export is used as-is (its return value
// is never awaited by the assertions here).
vi.mock("api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("api-client")>();
  return {
    ...actual,
    settingSet: vi.fn(() => Promise.resolve(null)),
    metadataFieldList: vi.fn(() => Promise.resolve([])),
    metadataFieldSetVisible: vi.fn(() => Promise.resolve(null)),
    metadataFieldSetOrder: vi.fn(() => Promise.resolve(null)),
    metadataFieldResetOrder: vi.fn(() => Promise.resolve(null)),
    metadataFieldSetDisplay: vi.fn(() => Promise.resolve(null)),
    metadataFieldSetSorting: vi.fn(() => Promise.resolve(null)),
    metadataTableList: vi.fn(() => Promise.resolve([])),
    metadataTableSetVisible: vi.fn(() => Promise.resolve(null)),
    metadataTableSetOrder: vi.fn(() => Promise.resolve(null)),
    metadataTableResetOrder: vi.fn(() => Promise.resolve(null)),
    metadataTableSetQuerydown: vi.fn(() => Promise.resolve(null)),
    metadataComputedColumnList: vi.fn(() => Promise.resolve([])),
    metadataComputedColumnSet: vi.fn(() => Promise.resolve(null)),
    metadataComputedColumnRename: vi.fn(() => Promise.resolve(null)),
    metadataComputedColumnDelete: vi.fn(() => Promise.resolve(null)),
    metadataCustomComparisonList: vi.fn(() => Promise.resolve([])),
    metadataCustomComparisonSet: vi.fn(() => Promise.resolve(null)),
    metadataCustomComparisonRename: vi.fn(() => Promise.resolve(null)),
    metadataCustomComparisonDelete: vi.fn(() => Promise.resolve(null)),
    settingDelete: vi.fn(() => Promise.resolve(null)),
    dml: vi.fn(() => Promise.resolve({})),
    folderAdd: vi.fn(() => Promise.resolve(null)),
    folderDelete: vi.fn(() => Promise.resolve(null)),
    folderRename: vi.fn(() => Promise.resolve(null)),
    sourceArrange: vi.fn(() => Promise.resolve(null)),
    queryAdd: vi.fn(() => Promise.resolve(null)),
    sourceRename: vi.fn(() => Promise.resolve(null)),
    sourceUpdateDefinition: vi.fn(() => Promise.resolve(null)),
    queryDelete: vi.fn(() => Promise.resolve(null)),
    collectionRescan: vi.fn(() => Promise.resolve(null)),
    presetAdd: vi.fn(() => Promise.resolve(null)),
    presetUpdate: vi.fn(() => Promise.resolve(null)),
    presetDelete: vi.fn(() => Promise.resolve(null)),
    presetList: vi.fn(() => Promise.resolve([])),
    presetBuiltInDefaultList: vi.fn(() => Promise.resolve([])),
    presetBuiltInDefaultSet: vi.fn(() => Promise.resolve(null)),
    tableSummarize: vi.fn(() => Promise.resolve([])),
  };
});
// A playlist's entries, read as raw SQL, so duplicating and deleting one can be
// exercised without a backend. Its writes still go through the mocked `dml`.
vi.mock("../../api/playlist", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/playlist")>();
  return {
    ...actual,
    fetchPlaylistEntries: vi.fn(() => Promise.resolve([])),
    fetchMaxPosition: vi.fn(() => Promise.resolve(null)),
  };
});
// The rating vocabulary's query, so `loadRatings` can be exercised without a
// compiler or a backend.
vi.mock("../../query/ratings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../query/ratings")>();
  return { ...actual, fetchRatings: vi.fn() };
});

// The run pipeline (`querydownReady` → `compileSavedQuery` → `runSql` →
// `buildResultFromArrow`) is replaced with instantly-resolving stand-ins, so
// `runQuery` can be exercised without a compiler or a backend. Each mock keeps
// the rest of its module real via `importOriginal`.
vi.mock("../../query/querydown", () => ({
  querydownReady: vi.fn(() => Promise.resolve()),
  querydownLoaded: vi.fn(() => true),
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
    runSqlScalar: vi.fn(),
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
// `trackIdColumn` is stubbed to pass its input straight through, so a test can
// hand `analyzeColumnSources`'s resolved value (any placeholder) as the
// track-id column index directly, without constructing a real `ColumnSources`.
vi.mock("../../query/lineage", () => ({
  analyzeColumnSources: vi.fn(),
  trackIdColumn: vi.fn((sources: unknown) => sources as number | undefined),
  recordKeyColumns: vi.fn(() => []),
}));

import {
  collectionRescan,
  metadataComputedColumnDelete,
  metadataComputedColumnList,
  metadataComputedColumnRename,
  metadataComputedColumnSet,
  metadataCustomComparisonDelete,
  metadataCustomComparisonList,
  metadataCustomComparisonRename,
  metadataCustomComparisonSet,
  metadataFieldList,
  metadataFieldSetOrder,
  metadataFieldResetOrder,
  metadataFieldSetDisplay,
  metadataFieldSetSorting,
  metadataFieldSetVisible,
  metadataTableList,
  metadataTableResetOrder,
  metadataTableSetOrder,
  metadataTableSetQuerydown,
  metadataTableSetVisible,
  type FieldRef,
  dml,
  folderAdd,
  folderDelete,
  folderRename,
  presetAdd,
  presetDelete,
  presetUpdate,
  presetList,
  tableSummarize,
  queryAdd,
  sourceArrange,
  queryDelete,
  sourceRename,
  sourceUpdateDefinition,
  settingDelete,
  settingSet,
  type Source,
} from "api-client";
import { fetchMaxPosition, fetchPlaylistEntries } from "../../api/playlist";
import { runSql, runSqlScalar } from "../../api/query";
import { fetchRatings } from "../../query/ratings";
import { compilePlaylist, compileSavedQuery } from "../../query/compile";
import {
  DIAGNOSTIC_SETTLE_MS,
  definitionError,
  DiagnosticError,
  type QueryDiagnostic,
} from "../../query/diagnostics";
import {
  analyzeColumnSources,
  recordKeyColumns,
  trackIdColumn,
} from "../../query/lineage";
import { buildResultFromArrow } from "../../query/result";
import { rowEntry, type EntryWrites } from "../../query/playlistEntries";
import { SETTINGS } from "../../state/settings";
import {
  defaultFieldMetadata,
  fieldRefKey,
  orderFields,
} from "../../query/fieldMetadata";
import { fieldRef } from "../../query/recordForm";
import { BUILT_IN_CONTEXTUAL_QUERY_IDS } from "../../query/builtIns/contextualQueries";
import {
  selectCanConvertToPlaylist,
  selectCanExport,
  selectCanRedo,
  selectCanUndo,
  selectCanWriteFromRows,
  selectFilterApplied,
  selectIsPristine,
  selectAnyFolderExpanded,
  selectIsUnsaved,
  selectNewRecordTable,
  selectPageTab,
  selectQueryTab,
  selectRowContext,
  selectSortApplied,
  selectComparisonExpression,
  selectComputedExpression,
  selectContextualQuery,
  selectEffectiveContextualQueries,
  selectFieldQuerydownOverride,
  selectFieldsArranged,
  selectPrelude,
  selectTableMetadata,
  selectEffectiveTableSettings,
  selectTableQuerydownOverride,
  selectTableSettings,
  selectTablesArranged,
} from "./selectors";
import { orderTables } from "../../query/tableSettings";

function openQueryTab(bundle: AppStoreBundle, id: string) {
  bundle.actions.openTab({ id, name: id, definition: "{}" });
}

describe("closeTab", () => {
  let bundle: AppStoreBundle;
  beforeEach(() => {
    bundle = createAppStore(fakeEnv());
  });

  it("drops the tab's page and selects a remaining neighbor", () => {
    openQueryTab(bundle, "a");
    openQueryTab(bundle, "b");
    openQueryTab(bundle, "c");
    const result = buildResultFromStringRows([["1"], ["2"]]);
    bundle.actions.setResults("b", result, { records: [] });
    bundle.actions.clickRow("b", 0, { shift: false, ctrl: false });
    bundle.actions.setRecordEditorRecords("b", "track", [
      { table: "track", key: [{ column: "id", value: "1" }] },
    ]);
    bundle.actions.toggleBuilderSection("b", "filter");
    bundle.actions.toggleFullEditor("b");
    bundle.actions.selectTab("b");

    bundle.actions.closeTab("b");

    const s = bundle.store.getState();
    expect(s.tabs.map((t) => t.id)).toEqual(["a", "c"]);
    expect(s.pages["b"]).toBeUndefined();
    expect(s.pages["a"]).toBeUndefined(); // never written, so never created
    // "c" was the tab active before "b" was selected.
    expect(s.activeTabId).toBe("c");
  });

  it("activates the next tab down the stack, not a neighbor in the tab bar", () => {
    for (const id of ["a", "b", "c", "d"]) openQueryTab(bundle, id);
    // Stack, top first: d c b a. Visit "a", then "c", then "b".
    bundle.actions.selectTab("a");
    bundle.actions.selectTab("c");
    bundle.actions.selectTab("b");
    expect(bundle.store.getState().tabHistory).toEqual(["b", "c", "a", "d"]);

    bundle.actions.closeTab("b");
    expect(bundle.store.getState().activeTabId).toBe("c");
    bundle.actions.closeTab("c");
    expect(bundle.store.getState().activeTabId).toBe("a");
    bundle.actions.closeTab("a");
    expect(bundle.store.getState().activeTabId).toBe("d");
    bundle.actions.closeTab("d");
    expect(bundle.store.getState().activeTabId).toBeNull();
    expect(bundle.store.getState().tabHistory).toEqual([]);
  });

  it("closing a tab that isn't active leaves the active one be", () => {
    for (const id of ["a", "b", "c"]) openQueryTab(bundle, id);
    bundle.actions.closeTab("a");
    const s = bundle.store.getState();
    expect(s.activeTabId).toBe("c");
    expect(s.tabHistory).toEqual(["c", "b"]);
  });
});

describe("tab switcher", () => {
  let bundle: AppStoreBundle;
  beforeEach(() => {
    bundle = createAppStore(fakeEnv());
    for (const id of ["a", "b", "c"]) openQueryTab(bundle, id);
    bundle.actions.selectTab("a");
    bundle.actions.selectTab("c"); // stack, top first: c a b
  });

  it("opens on the previous tab, and steps through them most recent first", () => {
    bundle.actions.stepTabSwitcher(1);
    expect(bundle.store.getState().tabSwitcher).toEqual({
      order: ["c", "a", "b"],
      index: 1,
    });
    bundle.actions.stepTabSwitcher(1);
    expect(bundle.store.getState().tabSwitcher?.index).toBe(2);
    bundle.actions.stepTabSwitcher(1);
    expect(bundle.store.getState().tabSwitcher?.index).toBe(0);
    // Nothing changes until it's committed.
    expect(bundle.store.getState().activeTabId).toBe("c");
  });

  it("opens backwards on the least recent tab", () => {
    bundle.actions.stepTabSwitcher(-1);
    expect(bundle.store.getState().tabSwitcher?.index).toBe(2);
  });

  it("activates the highlighted tab when committed", () => {
    bundle.actions.stepTabSwitcher(1);
    bundle.actions.stepTabSwitcher(1);
    bundle.actions.commitTabSwitcher();
    const s = bundle.store.getState();
    expect(s.tabSwitcher).toBeNull();
    expect(s.activeTabId).toBe("b");
    expect(s.tabHistory).toEqual(["b", "c", "a"]);
  });

  it("activates the tab clicked", () => {
    bundle.actions.stepTabSwitcher(1);
    bundle.actions.commitTabSwitcher(2);
    expect(bundle.store.getState().activeTabId).toBe("b");
  });

  it("leaves the active tab alone when cancelled", () => {
    bundle.actions.stepTabSwitcher(1);
    bundle.actions.cancelTabSwitcher();
    const s = bundle.store.getState();
    expect(s.tabSwitcher).toBeNull();
    expect(s.activeTabId).toBe("c");
  });

  it("doesn't open for a single tab", () => {
    const one = createAppStore(fakeEnv());
    openQueryTab(one, "a");
    one.actions.stepTabSwitcher(1);
    expect(one.store.getState().tabSwitcher).toBeNull();
  });
});

describe("naming an unsaved query tab", () => {
  let bundle: AppStoreBundle;
  beforeEach(() => {
    bundle = createAppStore(fakeEnv());
    vi.mocked(queryAdd).mockClear();
    vi.mocked(sourceRename).mockClear();
    bundle.actions.newQueryTab();
  });

  it("renames it on the tab alone, without saving it", () => {
    const id = bundle.store.getState().activeTabId!;
    bundle.actions.beginRename(id);
    bundle.actions.setRenameBuffer("  Road trip ");
    bundle.actions.commitRename();
    expect(selectQueryTab(bundle.store.getState(), id)).toMatchObject({
      name: "Road trip",
      persisted: false,
    });
    expect(vi.mocked(sourceRename)).not.toHaveBeenCalled();
    expect(vi.mocked(queryAdd)).not.toHaveBeenCalled();
  });

  it("lets the name be cleared again", () => {
    const id = bundle.store.getState().activeTabId!;
    bundle.actions.beginRename(id);
    bundle.actions.setRenameBuffer("x");
    bundle.actions.commitRename();
    bundle.actions.beginRename(id);
    bundle.actions.setRenameBuffer(" ");
    bundle.actions.commitRename();
    expect(selectQueryTab(bundle.store.getState(), id)?.name).toBe("");
  });

  it("saves the query under that name", () => {
    const id = bundle.store.getState().activeTabId!;
    bundle.actions.beginRename(id);
    bundle.actions.setRenameBuffer("Road trip");
    bundle.actions.commitRename();
    bundle.actions.saveQuery(id);
    expect(vi.mocked(queryAdd)).toHaveBeenCalledWith(
      expect.objectContaining({ id, name: "Road trip" }),
    );
    expect(bundle.store.getState().sources.data[0].name).toBe("Road trip");
  });

  it("keeps the name when the backend turns the save down", async () => {
    vi.mocked(queryAdd).mockRejectedValueOnce(new Error("500 nope"));
    const id = bundle.store.getState().activeTabId!;
    bundle.actions.beginRename(id);
    bundle.actions.setRenameBuffer("Road trip");
    bundle.actions.commitRename();
    bundle.actions.saveQuery(id);
    await vi.waitFor(() =>
      expect(selectQueryTab(bundle.store.getState(), id)).toMatchObject({
        name: "Road trip",
        persisted: false,
      }),
    );
  });
});

describe("clickRow / moveRowSelection", () => {
  let bundle: AppStoreBundle;
  beforeEach(() => {
    bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setResults(
      "a",
      buildResultFromStringRows([["0"], ["1"], ["2"], ["3"], ["4"]]),
    );
  });

  it("extends a shift-click range from the anchor", () => {
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    bundle.actions.clickRow("a", 3, { shift: true, ctrl: false });
    expect(
      [...(bundle.store.getState().pages["a"]?.selection?.rows ?? [])].sort(),
    ).toEqual([1, 2, 3]);
  });

  it("re-anchors on a plain click, so a later shift-click grows from there", () => {
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    bundle.actions.clickRow("a", 3, { shift: false, ctrl: false });
    bundle.actions.clickRow("a", 4, { shift: true, ctrl: false });
    expect(
      [...(bundle.store.getState().pages["a"]?.selection?.rows ?? [])].sort(),
    ).toEqual([3, 4]);
  });

  it("extends from the click lead on Shift+Arrow, not the anchor alone", () => {
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    bundle.actions.moveRowSelection("a", true, true); // Shift+Down from row 1
    expect(
      [...(bundle.store.getState().pages["a"]?.selection?.rows ?? [])].sort(),
    ).toEqual([1, 2]);
  });

  it("moves the lead without extending on a plain arrow key", () => {
    bundle.actions.clickRow("a", 2, { shift: false, ctrl: false });
    bundle.actions.moveRowSelection("a", false, false); // Up, no shift
    expect([
      ...(bundle.store.getState().pages["a"]?.selection?.rows ?? []),
    ]).toEqual([1]);
  });

  it("toggles rows on a plain click in multi-select mode", () => {
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    bundle.actions.setMultiSelect("a", true);
    bundle.actions.clickRow("a", 3, { shift: false, ctrl: false });
    bundle.actions.clickRow("a", 4, { shift: false, ctrl: false });
    bundle.actions.clickRow("a", 3, { shift: false, ctrl: false });
    expect(
      [...(bundle.store.getState().pages["a"]?.selection?.rows ?? [])].sort(),
    ).toEqual([1, 4]);
  });

  it("still extends a shift-click range in multi-select mode", () => {
    bundle.actions.setMultiSelect("a", true);
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    bundle.actions.clickRow("a", 3, { shift: true, ctrl: false });
    expect(
      [...(bundle.store.getState().pages["a"]?.selection?.rows ?? [])].sort(),
    ).toEqual([1, 2, 3]);
  });

  it("steps the arrow keys on from the row Locate selected", () => {
    const rows = () => [
      ...(bundle.store.getState().pages["a"]?.selection?.rows ?? []),
    ];
    bundle.actions.seedNowPlaying(
      {
        sourceTabId: "a",
        id: "t1",
        rowIndex: 1,
        title: null,
        artists: [],
        cover: null,
      },
      { ...IDLE_PLAYBACK, playing: true, hasNext: false },
    );
    bundle.actions.clickRow("a", 3, { shift: false, ctrl: false });

    bundle.actions.locateCurrentTrack();
    expect(rows()).toEqual([1]);
    bundle.actions.moveRowSelection("a", false, false); // Up
    expect(rows()).toEqual([0]);

    bundle.actions.clickRow("a", 3, { shift: false, ctrl: false });
    bundle.actions.locateCurrentTrack();
    bundle.actions.moveRowSelection("a", true, true); // Shift+Down
    expect(rows().sort()).toEqual([1, 2]);
  });

  it("grows a range from a fixed origin in multi-select's range mode", () => {
    const rows = () =>
      [...(bundle.store.getState().pages["a"]?.selection?.rows ?? [])].sort();
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    bundle.actions.setMultiSelect("a", true);
    bundle.actions.setRangeSelect("a", true);
    expect(selectRangeOrigin(bundle.store.getState(), "a")).toBe(1);
    bundle.actions.clickRow("a", 4, { shift: false, ctrl: false });
    expect(rows()).toEqual([1, 2, 3, 4]);
    bundle.actions.clickRow("a", 2, { shift: false, ctrl: false });
    expect(rows()).toEqual([1, 2]);
    expect(selectRangeOrigin(bundle.store.getState(), "a")).toBe(1);

    // Back out of range mode, a tap toggles again.
    bundle.actions.setRangeSelect("a", false);
    expect(selectRangeOrigin(bundle.store.getState(), "a")).toBeUndefined();
    bundle.actions.clickRow("a", 4, { shift: false, ctrl: false });
    expect(rows()).toEqual([1, 2, 4]);
  });

  it("leaves range mode with multi-select mode, and not without it", () => {
    bundle.actions.setRangeSelect("a", true);
    expect(bundle.store.getState().pages["a"]?.rangeSelect).toBeFalsy();
    bundle.actions.setMultiSelect("a", true);
    bundle.actions.setRangeSelect("a", true);
    bundle.actions.setMultiSelect("a", false);
    expect(bundle.store.getState().pages["a"]?.rangeSelect).toBe(false);
  });

  it("clears the selection without leaving multi-select mode", () => {
    bundle.actions.setMultiSelect("a", true);
    bundle.actions.selectAllRows("a");
    expect(bundle.store.getState().pages["a"]?.selection?.rows.size).toBe(5);
    bundle.actions.clearRowSelection("a");
    const page = bundle.store.getState().pages["a"];
    expect(page?.selection?.rows.size).toBe(0);
    expect(page?.multiSelect).toBe(true);
  });

  it("keeps the selection when multi-select mode is turned off", () => {
    bundle.actions.setMultiSelect("a", true);
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    bundle.actions.clickRow("a", 2, { shift: false, ctrl: false });
    bundle.actions.setMultiSelect("a", false);
    const s = bundle.store.getState();
    expect(s.pages["a"]?.multiSelect).toBe(false);
    expect([...(s.pages["a"]?.selection?.rows ?? [])].sort()).toEqual([1, 2]);
    // …and a plain click replaces the selection again.
    bundle.actions.clickRow("a", 4, { shift: false, ctrl: false });
    expect([
      ...(bundle.store.getState().pages["a"]?.selection?.rows ?? []),
    ]).toEqual([4]);
  });
});

describe("setResults", () => {
  it("clears the old selection and lineage, and nulls the playing row's index", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setResults("a", buildResultFromStringRows([["0"], ["1"]]), {
      records: [],
    });
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    bundle.actions.setMultiSelect("a", true);
    bundle.actions.seedNowPlaying(
      {
        sourceTabId: "a",
        id: "t1",
        rowIndex: 1,
        title: null,
        artists: [],
        cover: null,
      },
      { ...IDLE_PLAYBACK, playing: true, hasNext: false },
    );

    bundle.actions.setResults(
      "a",
      buildResultFromStringRows([["x"], ["y"], ["z"]]),
    );

    const s = bundle.store.getState();
    expect(s.pages["a"]?.selection).toBeUndefined();
    expect(s.pages["a"]?.multiSelect).toBe(false);
    expect(s.pages["a"]?.lineage).toBeUndefined();
    expect(s.currentTrack?.rowIndex).toBeNull();
    // The rest of the now-playing bar survives — only the row pointer is
    // invalidated (it's re-located once lineage analysis lands).
    expect(s.currentTrack?.id).toBe("t1");
  });
});

describe("setRecordEditorRecords", () => {
  it("dedupes records that name the same row", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setRecordEditorRecords("a", "track", [
      { table: "track", key: [{ column: "id", value: "1" }] },
      { table: "track", key: [{ column: "id", value: "1" }] },
      { table: "track", key: [{ column: "id", value: "2" }] },
    ]);
    expect(
      bundle.store.getState().pages["a"]?.recordEditor?.records,
    ).toHaveLength(2);
  });

  it("closes the editor when passed no records", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setRecordEditorRecords("a", "track", [
      { table: "track", key: [{ column: "id", value: "1" }] },
    ]);
    bundle.actions.setRecordEditorRecords("a", "track", []);
    expect(bundle.store.getState().pages["a"]?.recordEditor).toBeNull();
  });
});

describe("resyncRecordEditors", () => {
  it("re-points an open editor at a widened selection, and closes it once the selection empties", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setResults(
      "a",
      buildResultFromStringRows([["1"], ["2"], ["3"]]),
      { records: [{ table: "track", keyColumns: ["id"], keyIndices: [0] }] },
    );
    bundle.actions.clickRow("a", 0, { shift: false, ctrl: false });
    bundle.actions.setRecordEditorRecords("a", "track", [
      { table: "track", key: [{ column: "id", value: "1" }] },
    ]);

    // Widen the selection to rows 0 and 1 — the editor should pick up row 1's
    // record too.
    bundle.actions.clickRow("a", 1, { shift: true, ctrl: false });
    bundle.actions.resyncRecordEditors();
    expect(bundle.store.getState().pages["a"]?.recordEditor?.records).toEqual([
      { table: "track", key: [{ column: "id", value: "1" }] },
      { table: "track", key: [{ column: "id", value: "2" }] },
    ]);

    // Empty the selection (two Ctrl-clicks toggle both selected rows off) —
    // the editor should close.
    bundle.actions.clickRow("a", 0, { shift: false, ctrl: true });
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: true });
    bundle.actions.resyncRecordEditors();
    expect(bundle.store.getState().pages["a"]?.recordEditor).toBeNull();
  });

  it("leaves tabs with no open editor alone", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setResults("a", buildResultFromStringRows([["1"], ["2"]]));
    bundle.actions.clickRow("a", 0, { shift: false, ctrl: false });
    expect(() => bundle.actions.resyncRecordEditors()).not.toThrow();
    expect(bundle.store.getState().pages["a"]?.recordEditor).toBeNull();
  });

  it("holds the record it has when the selected rows name none of that table", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setResults("a", buildResultFromStringRows([["1"], ["2"]]), {
      records: [{ table: "track", keyColumns: ["id"], keyIndices: [0] }],
    });
    bundle.actions.clickRow("a", 0, { shift: false, ctrl: false });
    bundle.actions.setRecordEditorRecords("a", "album", [
      { table: "album", key: [{ column: "id", value: "7" }] },
    ]);

    // The rows carry track keys, never an album's — so there's no album for
    // the selection to re-point the editor at. It keeps the album it has: it
    // just has no row to write back through.
    bundle.actions.resyncRecordEditors();
    expect(bundle.store.getState().pages["a"]?.recordEditor?.records).toEqual([
      { table: "album", key: [{ column: "id", value: "7" }] },
    ]);
  });
});

describe("the record editor's way back", () => {
  const track = (id: string) => ({
    table: "track",
    key: [{ column: "id", value: id }],
  });
  const tag = { table: "tag", key: [{ column: "id", value: "g1" }] };

  /** Tab "a" with rows of tracks 1 and 2, the first selected and open in the
   * editor. */
  const opened = () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setResults("a", buildResultFromStringRows([["1"], ["2"]]), {
      records: [{ table: "track", keyColumns: ["id"], keyIndices: [0] }],
    });
    bundle.actions.clickRow("a", 0, { shift: false, ctrl: false });
    bundle.actions.editSelectedRows("a");
    return bundle;
  };
  const editor = (bundle: ReturnType<typeof opened>) =>
    bundle.store.getState().pages["a"]?.recordEditor;

  it("opens an embedded record on top, and goes back down, focusing each", () => {
    const bundle = opened();
    const focus = () => bundle.store.getState().recordEditorFocus?.seq;
    const opening = focus();
    expect(opening).toBeDefined();

    bundle.actions.pushRecordEditor("a", "tag", [tag]);
    expect(editor(bundle)).toEqual({
      table: "tag",
      records: [tag],
      back: [{ table: "track", records: [track("1")] }],
    });
    expect(focus()).toBe(opening! + 1);

    bundle.actions.popRecordEditor("a");
    expect(editor(bundle)).toEqual({
      table: "track",
      records: [track("1")],
      back: [],
    });
    expect(focus()).toBe(opening! + 2);

    // Nothing further back.
    bundle.actions.popRecordEditor("a");
    expect(editor(bundle)?.table).toBe("track");
  });

  it("stays where the user took it while the selection does", () => {
    const bundle = opened();
    bundle.actions.pushRecordEditor("a", "tag", [tag]);
    bundle.actions.resyncRecordEditors();
    expect(editor(bundle)?.table).toBe("tag");

    // Another row: the editor follows it, and starts over there.
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    bundle.actions.resyncRecordEditors();
    expect(editor(bundle)).toEqual({ table: "track", records: [track("2")] });
  });
});

describe("adding a record", () => {
  const track = (id: string) => ({
    table: "track",
    key: [{ column: "id", value: id }],
  });
  const draft = { table: "track", records: [{ table: "track", key: [] }] };

  /** Tab "a", a query of tracks with rows 1 and 2, the first selected and
   * open in the editor. */
  const opened = (base = "track") => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.setSchemaJson(FIXTURE_SCHEMA_JSON);
    bundle.actions.openTab({
      id: "a",
      name: "a",
      definition: JSON.stringify({ base }),
    });
    bundle.actions.setResults("a", buildResultFromStringRows([["1"], ["2"]]), {
      records: [{ table: "track", keyColumns: ["id"], keyIndices: [0] }],
    });
    bundle.actions.clickRow("a", 0, { shift: false, ctrl: false });
    bundle.actions.editSelectedRows("a");
    return bundle;
  };
  const page = (bundle: AppStoreBundle) => bundle.store.getState().pages["a"];

  it("adds to the query's base table, when the editor can edit it", () => {
    expect(selectNewRecordTable(opened().store.getState(), "a")).toBe("track");
    expect(
      selectNewRecordTable(opened("nope").store.getState(), "a"),
    ).toBeUndefined();
    expect(
      selectNewRecordTable(opened("").store.getState(), "a"),
    ).toBeUndefined();
    // A playlist's rows are its entries, which a new track wouldn't be one of.
    const bundle = opened();
    bundle.actions.openTab(PLAYLIST_SOURCE);
    expect(
      selectNewRecordTable(bundle.store.getState(), PLAYLIST_SOURCE.id),
    ).toBeUndefined();
  });

  it("opens the editor on a new record, putting the selection down", () => {
    const bundle = opened();
    bundle.actions.pushRecordEditor("a", "album", [
      { table: "album", key: [{ column: "id", value: "a1" }] },
    ]);
    bundle.actions.openNewRecord("a");
    expect(page(bundle)?.recordEditor).toEqual(draft);
    expect(page(bundle)?.selection?.rows.size ?? 0).toBe(0);
  });

  it("stays on the new record until a row is selected", () => {
    const bundle = opened();
    bundle.actions.openNewRecord("a");
    bundle.actions.resyncRecordEditors();
    expect(page(bundle)?.recordEditor).toEqual(draft);
    // Rows landing again are no reason to leave it.
    bundle.actions.setResults(
      "a",
      buildResultFromStringRows([["1"], ["2"]]),
      { records: [{ table: "track", keyColumns: ["id"], keyIndices: [0] }] },
      true,
    );
    bundle.actions.resyncRecordEditors();
    expect(page(bundle)?.recordEditor).toEqual(draft);

    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    bundle.actions.resyncRecordEditors();
    expect(page(bundle)?.recordEditor).toEqual({
      table: "track",
      records: [track("2")],
    });
  });

  it("moves on to the record once it's created, and re-runs the page", async () => {
    const bundle = opened();
    bundle.actions.openNewRecord("a");
    vi.mocked(runSql).mockClear();
    bundle.actions.recordCreated("a", "track", track("9").key);
    expect(page(bundle)?.recordEditor).toEqual({
      table: "track",
      records: [track("9")],
    });
    await vi.waitFor(() => expect(runSql).toHaveBeenCalledTimes(1));
    // Still on it as the rows land, with nothing selected.
    bundle.actions.resyncRecordEditors();
    expect(page(bundle)?.recordEditor?.records).toEqual([track("9")]);
  });

  it("finds the draft beneath a record the user went on into", () => {
    const bundle = opened();
    bundle.actions.openNewRecord("a");
    const album = { table: "album", key: [{ column: "id", value: "a1" }] };
    bundle.actions.pushRecordEditor("a", "album", [album]);
    bundle.actions.recordCreated("a", "track", track("9").key);
    expect(page(bundle)?.recordEditor).toEqual({
      table: "album",
      records: [album],
      back: [{ table: "track", records: [track("9")] }],
    });
  });
});

describe("toggleFilterPreset", () => {
  it("collapses the expanded preset when it's the one just removed", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.store.setState((s) => {
      s.presets.push({
        id: "p1",
        name: "Preset",
        baseTable: "track",
        section: "filter",
        definition: "",
        filterStrategy: "querydown" as const,
        isDefault: false,
        createdAt: 0,
        modifiedAt: 0,
      });
    });
    bundle.actions.toggleFilterPreset("a", "p1"); // add it
    bundle.actions.toggleExpandPreset("a", "p1"); // expand it
    expect(bundle.store.getState().pages["a"]?.expandedPresets).toEqual(["p1"]);

    bundle.actions.toggleFilterPreset("a", "p1"); // remove it again

    expect(bundle.store.getState().pages["a"]?.expandedPresets).toEqual([]);
  });

  it("leaves a different preset's expansion alone", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.toggleExpandPreset("a", "other");
    bundle.actions.toggleFilterPreset("a", "p1");
    bundle.actions.toggleFilterPreset("a", "p1");
    expect(bundle.store.getState().pages["a"]?.expandedPresets).toEqual([
      "other",
    ]);
  });

  it("keeps any number open, through switching sections", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    const expanded = () => bundle.store.getState().pages["a"]?.expandedPresets;
    bundle.actions.toggleExpandPreset("a", "p1");
    bundle.actions.toggleExpandPreset("a", "p2");
    expect(expanded()).toEqual(["p1", "p2"]);
    bundle.actions.toggleBuilderSection("a", "sort");
    bundle.actions.focusBuilderSection("a", "filter");
    expect(expanded()).toEqual(["p1", "p2"]);
    bundle.actions.toggleExpandPreset("a", "p1");
    expect(expanded()).toEqual(["p2"]);
  });
});

describe("default presets", () => {
  const preset = (
    id: string,
    section: "filter" | "sort" | "display",
    baseTable = "track",
  ) => ({
    id,
    name: id,
    baseTable,
    section,
    definition: "",
    filterStrategy: "querydown" as const,
    isDefault: true,
    createdAt: 0,
    modifiedAt: 0,
  });
  const defaults = (bundle: AppStoreBundle) =>
    bundle.store
      .getState()
      .presets.filter((p) => p.isDefault)
      .map((p) => p.id);

  let bundle: AppStoreBundle;
  beforeEach(() => {
    bundle = createAppStore(fakeEnv());
    bundle.actions.openTab({
      id: "a",
      name: "a",
      definition: JSON.stringify({ base: "track" }),
    });
    bundle.store.setState((s) => {
      s.presets.push(
        preset("f", "filter"),
        preset("s", "sort"),
        preset("d", "display"),
        preset("s-album", "sort", "album"),
      );
    });
  });

  it("saving a new default sort displaces the table's old one", () => {
    bundle.actions.openPresetSave("sort", "\\\\title");
    bundle.actions.patchPresetSave({ name: "by title", isDefault: true });
    bundle.actions.confirmPresetSave("a");
    const added = bundle.store.getState().presets.at(-1)!.id;
    expect(defaults(bundle)).toEqual(["f", "d", "s-album", added]);
  });

  it("saves a filter as a preset in the strategy it's written in", () => {
    bundle.actions.openPresetSave("filter", "can't", "basic_text");
    bundle.actions.patchPresetSave({ name: "cant" });
    bundle.actions.confirmPresetSave("a");
    expect(bundle.store.getState().presets.at(-1)).toMatchObject({
      definition: "can't",
      filterStrategy: "basic_text",
    });
  });

  it("saving a new default filter keeps the others", () => {
    bundle.actions.openPresetSave("filter", "jazz");
    bundle.actions.patchPresetSave({ name: "jazz", isDefault: true });
    bundle.actions.confirmPresetSave("a");
    const added = bundle.store.getState().presets.at(-1)!.id;
    expect(defaults(bundle)).toEqual(["f", "s", "d", "s-album", added]);
  });

  it("making a display the default displaces the old one at once", () => {
    bundle.store.setState((s) => {
      s.presets.push({ ...preset("d2", "display"), isDefault: false });
    });
    bundle.actions.patchPreset("d2", { isDefault: true });
    expect(defaults(bundle)).toEqual(["f", "s", "s-album", "d2"]);
  });

  it("gives an unsaved preset no say in what's a default", () => {
    bundle.actions.openPresetDraft("track", "display");
    const id = bundle.store.getState().unsavedPresets[0].id;
    bundle.actions.patchPreset(id, { name: "mine", isDefault: true });
    expect(defaults(bundle)).toEqual(["f", "s", "d", "s-album"]);
    bundle.actions.newQueryTab();
    const tab = bundle.store.getState().tabs.at(-1);
    expect(tab?.kind === "query" && tab.live.display).toEqual({ preset: "d" });
    bundle.actions.savePreset(id);
    expect(defaults(bundle)).toEqual(["f", "s", "s-album", id]);
  });
});

describe("the Data structure page", () => {
  const preset = (
    id: string,
    section: "filter" | "sort" | "display",
    isDefault = false,
  ) => ({
    id,
    name: id,
    baseTable: "track",
    section,
    definition: `${id} definition`,
    filterStrategy: "querydown" as const,
    isDefault,
    createdAt: 0,
    modifiedAt: 0,
  });
  const presets = (bundle: AppStoreBundle) => bundle.store.getState().presets;
  /** The tree items that are open, in no particular order. */
  const expanded = (b: AppStoreBundle = bundle) =>
    Object.keys(b.store.getState().structure.expanded).sort();
  const sorted = (ids: readonly string[]) => [...ids].sort();

  let bundle: AppStoreBundle;
  beforeEach(() => {
    vi.mocked(presetAdd).mockClear();
    vi.mocked(presetUpdate).mockClear();
    vi.mocked(presetDelete).mockClear();
    vi.mocked(tableSummarize).mockReset();
    vi.mocked(tableSummarize).mockResolvedValue([]);
    bundle = createAppStore(fakeEnv());
    bundle.store.setState((s) => {
      s.presets.push(preset("f", "filter"), preset("s", "sort", true));
    });
  });

  it("opens one tab, however often it's asked for", () => {
    bundle.actions.openStructureTab();
    bundle.actions.openTab({ id: "a", name: "a", definition: "{}" });
    bundle.actions.openStructureTab();
    const s = bundle.store.getState();
    expect(s.tabs.map((t) => t.kind)).toEqual(["structure", "query"]);
    expect(s.activeTabId).toBe(STRUCTURE_TAB_ID);
  });

  it("starts with the tables listed and nothing else open", () => {
    expect(expanded()).toEqual(sorted(DEFAULT_EXPANDED));
  });

  it("opens and closes items, and remembers which are open", () => {
    const env = fakeEnv();
    const before = createAppStore(env);
    before.actions.setStructureExpanded(["table:track", "prelude"], true);
    before.actions.setStructureExpanded(["tables"], false);
    expect(expanded(before)).toEqual(["prelude", "table:track"]);
    before.dispose();

    const after = createAppStore(env);
    expect(expanded(after)).toEqual(["prelude", "table:track"]);
    // Everything closed is a state of its own, not a first visit.
    after.actions.setStructureExpanded(["table:track", "prelude"], false);
    after.dispose();
    const again = createAppStore(env);
    expect(expanded(again)).toEqual([]);
    again.dispose();
  });

  it("keeps what's open once its tab has closed, but not what was being written", () => {
    bundle.actions.openStructureTab();
    bundle.actions.setStructureExpanded(["table:track"], true);
    bundle.actions.toggleManagedPreset("f");
    bundle.actions.patchPreset("f", { name: "renamed" });
    bundle.actions.openPresetDraft("track", "sort");
    bundle.actions.editPrelude("custom prelude");
    const draft = bundle.store.getState().unsavedPresets[0].id;
    bundle.actions.closeTab(STRUCTURE_TAB_ID);
    const s = bundle.store.getState();
    // The unsaved preset it was writing goes with it, and the prelude's edit.
    expect(s.unsavedPresets).toEqual([]);
    expect(s.structure.drafts).toEqual([]);
    expect(s.preludeDraft).toBeNull();
    expect(expanded()).toEqual(
      sorted([...presetSectionPath("track", "sort"), presetItemId("f")]),
    );
    expect(expanded()).not.toContain(presetItemId(draft));
    // A preset still open is listed under the name it has now.
    expect(s.structure.listedNames).toEqual({ f: "renamed" });
  });

  it("notes the name of a preset restored open, once the presets load", async () => {
    const env = fakeEnv();
    env.storage.setItem(
      "structureExpanded",
      JSON.stringify([presetItemId("f"), presetItemId("gone")]),
    );
    const restored = createAppStore(env);
    expect(restored.store.getState().structure.listedNames).toEqual({});
    vi.mocked(presetList).mockResolvedValueOnce([preset("f", "filter")]);
    await restored.actions.loadPresets();
    expect(restored.store.getState().structure.listedNames).toEqual({ f: "f" });
    restored.dispose();
  });

  it("reads the tables' statistics once as it opens, and again on Refresh", async () => {
    const summary = [
      { schema: "main", name: "track", rowCount: 3, columns: [] },
    ];
    vi.mocked(tableSummarize).mockResolvedValue(summary);
    expect(bundle.store.getState().tableSummaries.status).toBe("idle");
    bundle.actions.ensureTableSummaries();
    // A second call while they're on their way asks for nothing.
    bundle.actions.ensureTableSummaries();
    expect(bundle.store.getState().tableSummaries.status).toBe("loading");
    await vi.waitFor(() =>
      expect(bundle.store.getState().tableSummaries).toEqual({
        status: "ready",
        data: summary,
      }),
    );
    bundle.actions.ensureTableSummaries();
    expect(tableSummarize).toHaveBeenCalledTimes(1);

    await bundle.actions.loadTableSummaries();
    expect(tableSummarize).toHaveBeenCalledTimes(2);
  });

  it("keeps the statistics it has when reading them again fails", async () => {
    const summary = [
      { schema: "main", name: "track", rowCount: 3, columns: [] },
    ];
    vi.mocked(tableSummarize).mockResolvedValueOnce(summary);
    await bundle.actions.loadTableSummaries();
    vi.mocked(tableSummarize).mockRejectedValueOnce(new Error("no"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await bundle.actions.loadTableSummaries();
    error.mockRestore();
    expect(bundle.store.getState().tableSummaries).toEqual({
      status: "error",
      data: summary,
    });
  });

  it("reads the statistics afresh after its tab has closed", async () => {
    let land: (value: never[]) => void = () => {};
    vi.mocked(tableSummarize).mockReturnValueOnce(
      new Promise((resolve) => {
        land = resolve;
      }),
    );
    bundle.actions.openStructureTab();
    bundle.actions.ensureTableSummaries();
    bundle.actions.closeTab(STRUCTURE_TAB_ID);
    // A read that lands after the tab has gone is nobody's.
    land([]);
    await Promise.resolve();
    expect(bundle.store.getState().tableSummaries.status).toBe("idle");
    bundle.actions.ensureTableSummaries();
    expect(tableSummarize).toHaveBeenCalledTimes(2);
  });

  it("duplicates a preset as an ordinary one, opened on the page", () => {
    bundle.actions.duplicatePreset("s");
    const draft = bundle.store.getState().unsavedPresets[0];
    expect(draft).toMatchObject({
      name: "s copy",
      definition: "s definition",
      section: "sort",
      isDefault: false,
    });
    expect(bundle.store.getState().structure.drafts).toEqual([draft.id]);
    bundle.actions.savePreset(draft.id);
    const s = bundle.store.getState();
    const copy = s.presets.at(-1)!;
    expect(copy).toMatchObject({
      id: draft.id,
      name: "s copy",
      section: "sort",
      isDefault: false,
    });
    expect(copy.id).not.toBe("s");
    // The original stays the default.
    expect(s.presets.find((p) => p.id === "s")?.isDefault).toBe(true);
    expect(s.unsavedPresets).toEqual([]);
    expect(s.structure.drafts).toEqual([]);
    // The tree is open down to it, and it's open itself.
    expect(expanded()).toEqual(
      sorted([...presetSectionPath("track", "sort"), presetItemId(copy.id)]),
    );
    expect(presetAdd).toHaveBeenCalledWith(copy);
  });

  it("creates a preset on another table, taking over its default", () => {
    bundle.actions.openPresetDraft("album", "sort");
    const id = bundle.store.getState().unsavedPresets[0].id;
    expect(expanded()).toEqual(
      sorted([...presetSectionPath("album", "sort"), presetItemId(id)]),
    );
    bundle.actions.patchPreset(id, { name: "by year", isDefault: true });
    bundle.actions.savePreset(id);
    // The album's default sort doesn't displace the track's.
    expect(
      presets(bundle)
        .filter((p) => p.isDefault)
        .map((p) => [p.baseTable, p.name]),
    ).toEqual([
      ["track", "s"],
      ["album", "by year"],
    ]);
  });

  it("discards a new preset being written", () => {
    bundle.actions.openPresetDraft("track", "filter");
    const id = bundle.store.getState().unsavedPresets[0].id;
    bundle.actions.requestPresetDelete(id);
    const s = bundle.store.getState();
    expect(s.pendingPresetDelete).toBeNull();
    expect(s.unsavedPresets).toEqual([]);
    expect(s.structure.drafts).toEqual([]);
    expect(expanded()).not.toContain(presetItemId(id));
  });

  it("won't create a preset without a name", () => {
    bundle.actions.openPresetDraft("track", "filter");
    const id = bundle.store.getState().unsavedPresets[0].id;
    bundle.actions.savePreset(id);
    expect(presets(bundle)).toHaveLength(2);
    expect(bundle.store.getState().unsavedPresets.map((p) => p.id)).toEqual([
      id,
    ]);
    expect(presetAdd).not.toHaveBeenCalled();
  });

  it("opens any number of presets, each holding its place until closed", () => {
    bundle.actions.toggleManagedPreset("f");
    bundle.actions.toggleManagedPreset("s");
    bundle.actions.patchPreset("f", { name: "zebra" });
    expect(expanded()).toEqual(
      sorted([...DEFAULT_EXPANDED, presetItemId("f"), presetItemId("s")]),
    );
    expect(bundle.store.getState().structure.listedNames).toEqual({
      f: "f",
      s: "s",
    });
    bundle.actions.toggleManagedPreset("f");
    expect(expanded()).toEqual(
      sorted([...DEFAULT_EXPANDED, presetItemId("s")]),
    );
    expect(bundle.store.getState().structure.listedNames).toEqual({ s: "s" });
  });

  it("opens at a table's presets, bringing them into view", () => {
    bundle.actions.setStructureExpanded(["tables"], false);
    bundle.actions.openStructureTab({ table: "album" });
    expect(expanded()).toEqual(sorted(presetSectionPath("album")));
    expect(bundle.store.getState().structure.reveal).toBe("table:album/query");
    bundle.actions.clearStructureReveal();
    expect(bundle.store.getState().structure.reveal).toBeNull();

    bundle.actions.openStructureTab({ table: "track", section: "sort" });
    expect(expanded()).toEqual(
      sorted([
        ...presetSectionPath("album"),
        ...presetSectionPath("track", "sort").slice(1),
      ]),
    );
    expect(bundle.store.getState().structure.reveal).toBe(
      "table:track/query/sort",
    );
  });

  it("opens at the prelude, for a query whose problem is in it", () => {
    bundle.actions.openTab({ id: "a", name: "a", definition: "{}" });
    // Any page write makes the tab's page; this one has nothing else to it.
    bundle.actions.toggleBuilderSection("a", "filter");
    bundle.store.setState((s) => {
      s.pages["a"].diagnostic = {
        kind: "definition",
        reason: "nope",
        hint: null,
        origin: { kind: "prelude" },
        source: "",
        range: null,
        notes: [],
      };
    });
    bundle.actions.revealDiagnostic("a");
    const s = bundle.store.getState();
    expect(s.activeTabId).toBe(STRUCTURE_TAB_ID);
    expect(s.structure.expanded[PRELUDE_ITEM]).toBe(true);
    expect(s.structure.reveal).toBe(PRELUDE_ITEM);
  });

  it("opens the Data structure page on the computed column a problem is in", () => {
    openQueryTab(bundle, "a");
    bundle.actions.toggleBuilderSection("a", "filter");
    bundle.store.setState((s) => {
      s.pages["a"].diagnostic = {
        kind: "compile",
        reason: "nope",
        hint: null,
        origin: { kind: "computedColumn", table: "track", name: "year" },
        source: "album.yeer",
        range: null,
        notes: [],
      };
    });
    bundle.actions.revealDiagnostic("a");
    const s = bundle.store.getState();
    const path = computedColumnPath("track", "year");
    expect(s.activeTabId).toBe(STRUCTURE_TAB_ID);
    expect(path.every((item) => s.structure.expanded[item])).toBe(true);
    expect(s.structure.reveal).toBe(path[path.length - 1]);
  });

  it("reveals an item of the tree, opening it", () => {
    bundle.actions.revealStructureItem("table:track/fields/x");
    const { structure } = bundle.store.getState();
    expect(structure.expanded["table:track/fields/x"]).toBe(true);
    expect(structure.reveal).toBe("table:track/fields/x");
  });

  it("deletes a preset, and whatever was open on it", () => {
    bundle.actions.openTab({
      id: "a",
      name: "a",
      definition: JSON.stringify({
        base: "track",
        filter: { custom: "", presets: ["f"] },
      }),
    });
    bundle.actions.toggleExpandPreset("a", "f");
    bundle.actions.toggleManagedPreset("f");
    bundle.actions.patchPreset("f", { name: "renamed" });
    bundle.actions.requestPresetDelete("f");
    bundle.actions.confirmPresetDelete();
    const s = bundle.store.getState();
    expect(s.presets.map((p) => p.id)).toEqual(["s"]);
    expect(s.presetSaves).toEqual({});
    expect(expanded()).not.toContain(presetItemId("f"));
    expect(s.structure.listedNames).toEqual({});
    expect(s.pages["a"]?.expandedPresets).toEqual([]);
    expect(s.pendingPresetDelete).toBeNull();
    expect(presetDelete).toHaveBeenCalledWith({ id: "f" });
  });
});

describe("editing a preset", () => {
  const IDLE = 5000;
  const preset = (id: string, section = "filter") => ({
    id,
    name: id,
    baseTable: "track",
    section,
    definition: `title:${id}`,
    filterStrategy: "querydown" as const,
    isDefault: false,
    createdAt: 0,
    modifiedAt: 0,
  });
  /** Opens a saved query tab with `id`, using `filterPresets`. */
  const open = (id: string, filterPresets: string[] = []) =>
    bundle.actions.openTab({
      id,
      name: id,
      definition: JSON.stringify({
        base: "track",
        filter: { custom: "", presets: filterPresets },
      }),
    });
  const live = (id: string) => {
    const t = bundle.store.getState().tabs.find((x) => x.id === id);
    if (t?.kind !== "query") throw new Error(`no query tab ${id}`);
    return t.live;
  };

  let bundle: AppStoreBundle;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(presetAdd).mockReset();
    vi.mocked(presetAdd).mockResolvedValue(null);
    vi.mocked(presetUpdate).mockReset();
    vi.mocked(presetUpdate).mockResolvedValue(null);
    vi.mocked(sourceUpdateDefinition).mockClear();
    bundle = createAppStore(fakeEnv());
    bundle.actions.setSchemaJson(FIXTURE_SCHEMA_JSON);
    bundle.store.setState((s) => {
      s.presets.push(preset("f"), preset("s", "sort"));
    });
  });
  afterEach(() => {
    bundle.dispose();
    vi.useRealTimers();
  });

  it("applies a change at once and writes it once the app goes quiet", async () => {
    bundle.actions.patchPreset("f", { definition: "title:a" });
    bundle.actions.patchPreset("f", { definition: "title:ab" });
    const s = bundle.store.getState();
    expect(s.presets[0].definition).toBe("title:ab");
    expect(selectEffectivePresets(s)[0].definition).toBe("title:ab");
    expect(selectPresetUnsaved(s, "f")).toBe(false);

    await vi.advanceTimersByTimeAsync(IDLE - 1);
    expect(presetUpdate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(presetUpdate).toHaveBeenCalledTimes(1);
    expect(presetUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "f", definition: "title:ab" }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(bundle.store.getState().presetSaves).toEqual({});
  });

  it("writes at once when the user leaves the editor", async () => {
    bundle.actions.patchPreset("f", { name: "renamed" });
    bundle.actions.flushPresetSave("f");
    expect(presetUpdate).toHaveBeenCalledTimes(1);
    expect(presetUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "f", name: "renamed" }),
    );
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(presetUpdate).toHaveBeenCalledTimes(1);
  });

  it("keeps a later change waiting past a write that landed", async () => {
    let land = () => {};
    vi.mocked(presetUpdate).mockReturnValueOnce(
      new Promise((resolve) => {
        land = () => resolve(null);
      }),
    );
    bundle.actions.patchPreset("f", { definition: "title:one" });
    bundle.actions.flushPresetSave("f");
    bundle.actions.patchPreset("f", { definition: "title:two" });
    land();
    await vi.advanceTimersByTimeAsync(0);
    expect(bundle.store.getState().presetSaves["f"]?.saved.definition).toBe(
      "title:one",
    );
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(presetUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({ definition: "title:two" }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(bundle.store.getState().presetSaves).toEqual({});
  });

  it("marks a failed write, retries it on Save, and reverts to the backend's copy", async () => {
    vi.mocked(presetUpdate).mockRejectedValueOnce(new Error("no"));
    bundle.actions.patchPreset("f", { definition: "title:bad" });
    bundle.actions.flushPresetSave("f");
    await vi.advanceTimersByTimeAsync(0);
    expect(selectPresetUnsaved(bundle.store.getState(), "f")).toBe(true);

    vi.mocked(presetUpdate).mockRejectedValueOnce(new Error("no"));
    bundle.actions.savePreset("f");
    expect(presetUpdate).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(0);
    expect(selectPresetUnsaved(bundle.store.getState(), "f")).toBe(true);

    bundle.actions.revertPreset("f");
    const s = bundle.store.getState();
    expect(s.presets[0].definition).toBe("title:f");
    expect(selectPresetUnsaved(s, "f")).toBe(false);
    expect(s.presetSaves).toEqual({});
  });

  it("holds the write while the name is blank", async () => {
    bundle.actions.patchPreset("f", { name: " " });
    expect(selectPresetUnsaved(bundle.store.getState(), "f")).toBe(true);
    bundle.actions.flushPresetSave("f");
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(presetUpdate).not.toHaveBeenCalled();

    bundle.actions.revertPreset("f");
    expect(bundle.store.getState().presets[0].name).toBe("f");
    expect(selectPresetUnsaved(bundle.store.getState(), "f")).toBe(false);
  });

  it("re-runs the open pages using it, after a pause in the typing", async () => {
    open("uses", ["f"]);
    open("doesnt");
    // Their first runs land.
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(runSql).mockClear();
    bundle.actions.patchPreset("f", { definition: "title:x" });
    bundle.actions.patchPreset("f", { definition: "title:xy" });
    await vi.advanceTimersByTimeAsync(299);
    expect(runSql).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    // Only the page using it, once.
    expect(runSql).toHaveBeenCalledTimes(1);
  });

  it("doesn't re-run for a change to its name", async () => {
    open("uses", ["f"]);
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(runSql).mockClear();
    bundle.actions.patchPreset("f", { name: "renamed" });
    await vi.advanceTimersByTimeAsync(300);
    expect(runSql).not.toHaveBeenCalled();
  });

  it("switches a filter preset's strategy, rewriting it, and writes both", async () => {
    open("uses", ["f"]);
    bundle.actions.setPresetFilterStrategy("f", "basic_text");
    let f = bundle.store.getState().presets[0];
    // Querydown is kept as written, to be read as words.
    expect(f).toMatchObject({
      definition: "title:f",
      filterStrategy: "basic_text",
    });
    bundle.actions.patchPreset("f", { definition: "can't go" });
    bundle.actions.setPresetFilterStrategy("f", "querydown");
    f = bundle.store.getState().presets[0];
    // Basic text becomes the Querydown it stood for.
    expect(f).toMatchObject({
      definition: `"can't" go`,
      filterStrategy: "querydown",
    });
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(presetUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: "f",
        definition: `"can't" go`,
        filterStrategy: "querydown",
      }),
    );
  });

  it("re-runs a page using a preset whose strategy changes", async () => {
    open("uses", ["f"]);
    await vi.advanceTimersByTimeAsync(0);
    vi.mocked(runSql).mockClear();
    bundle.actions.setPresetFilterStrategy("f", "basic_text");
    await vi.advanceTimersByTimeAsync(300);
    expect(runSql).toHaveBeenCalledTimes(1);
  });

  it("keeps unwritten changes through a reload of the list", async () => {
    vi.mocked(presetList).mockResolvedValueOnce([
      preset("f"),
      preset("s", "sort"),
    ]);
    bundle.actions.patchPreset("f", { definition: "title:mine" });
    await bundle.actions.loadPresets();
    const s = bundle.store.getState();
    const definition = (id: string) =>
      s.presets.find((p) => p.id === id)?.definition;
    expect(definition("f")).toBe("title:mine");
    expect(definition("s")).toBe("title:s");
  });

  describe("in a query", () => {
    it("inlines a filter preset after what's there, on a new line", () => {
      open("a", ["f"]);
      bundle.actions.setFilterCustom("a", "year:1999");
      bundle.actions.toggleExpandPreset("a", "f");
      bundle.actions.inlinePreset("a", "filter", "f");
      expect(live("a").filter).toEqual({
        custom: "year:1999\ntitle:f",
        presets: [],
      });
      expect(bundle.store.getState().pages["a"]?.expandedPresets).toEqual([]);
    });

    it("inlines a filter preset as the whole of an empty custom filter", () => {
      open("a", ["f"]);
      bundle.actions.inlinePreset("a", "filter", "f");
      expect(live("a").filter).toEqual({ custom: "title:f", presets: [] });
    });

    it("inlines the version being edited", () => {
      open("a", ["f"]);
      bundle.actions.patchPreset("f", { definition: "title:edited" });
      bundle.actions.inlinePreset("a", "filter", "f");
      expect(live("a").filter.custom).toBe("title:edited");
    });

    it("inlines a basic-text preset into a basic-text filter as it's written", () => {
      open("a", ["f"]);
      bundle.actions.setFilterStrategy("a", "basic_text");
      bundle.actions.setFilterCustom("a", "can't");
      bundle.actions.patchPreset("f", {
        definition: "go",
        filterStrategy: "basic_text",
      });
      bundle.actions.inlinePreset("a", "filter", "f");
      expect(live("a").filter).toEqual({
        custom: "can't\ngo",
        presets: [],
        strategy: "basic_text",
      });
    });

    it("inlines across strategies as Querydown, finding what it found", () => {
      open("a", ["f"]);
      bundle.actions.setFilterStrategy("a", "basic_text");
      bundle.actions.setFilterCustom("a", "can't");
      bundle.actions.inlinePreset("a", "filter", "f");
      expect(live("a").filter).toEqual({
        custom: `"can't"\ntitle:f`,
        presets: [],
      });
    });

    it("inlines a sort preset as the custom sort", () => {
      open("a");
      bundle.actions.setSectionContent("a", "sort", { preset: "s" });
      bundle.actions.inlinePreset("a", "sort", "s");
      expect(live("a").sort).toEqual({ custom: "title:s" });
    });

    it("removes a preset, leaving the section empty", () => {
      open("a", ["f"]);
      bundle.actions.setSectionContent("a", "sort", { preset: "s" });
      bundle.actions.removePreset("a", "filter", "f");
      bundle.actions.removePreset("a", "sort", "s");
      expect(live("a").filter.presets).toEqual([]);
      expect(live("a").sort).toEqual({ custom: "" });
    });

    it("removes a playlist's sort preset back to the playlist's order", () => {
      bundle.actions.openTab(PLAYLIST_SOURCE);
      const id = PLAYLIST_SOURCE.id;
      bundle.actions.setSectionContent(id, "sort", { preset: "s" });
      bundle.actions.removePreset(id, "sort", "s");
      const t = bundle.store.getState().tabs.find((x) => x.id === id);
      expect(t?.kind === "playlist" && t.live.sort).toEqual({
        builtin: { preset: "playlist_order" },
      });
    });
  });

  describe("that's never been saved", () => {
    const added = () => bundle.store.getState().unsavedPresets[0];

    it("adds a blank one in force in the section, open, before any save", () => {
      open("a");
      bundle.actions.addNewPreset("a", "filter");
      const s = bundle.store.getState();
      expect(added()).toMatchObject({
        name: "",
        definition: "",
        baseTable: "track",
        section: "filter",
      });
      expect(live("a").filter.presets).toEqual([added().id]);
      expect(s.pages["a"]?.builderSection).toBe("filter");
      expect(s.pages["a"]?.expandedPresets).toEqual([added().id]);
      expect(s.presets.map((p) => p.id)).toEqual(["f", "s"]);
      expect(selectEffectivePresets(s).map((p) => p.id)).toContain(added().id);
      expect(selectPresetUnsaved(s, added().id)).toBe(true);
      expect(presetAdd).not.toHaveBeenCalled();
    });

    it("runs the query with it as it's written, writing nothing", async () => {
      open("a");
      await vi.advanceTimersByTimeAsync(0);
      bundle.actions.addNewPreset("a", "filter");
      await vi.advanceTimersByTimeAsync(0);
      vi.mocked(runSql).mockClear();
      // Its text is in the SQL now, which is what the rows are fetched for.
      vi.mocked(compileSavedQuery).mockReturnValue({
        sql: "select 1 where title like '%new%'",
        columnAnnotations: [],
        queryAnnotation: null,
      });
      bundle.actions.patchPreset(added().id, { definition: "title:new" });
      await vi.advanceTimersByTimeAsync(300);
      expect(runSql).toHaveBeenCalledTimes(1);
      vi.mocked(compileSavedQuery).mockReturnValue({
        sql: "select 1",
        columnAnnotations: [],
        queryAnnotation: null,
      });
      await vi.advanceTimersByTimeAsync(IDLE);
      expect(presetUpdate).not.toHaveBeenCalled();
      expect(presetAdd).not.toHaveBeenCalled();
    });

    it("leaves it out of what a saved query stores, until it's saved", async () => {
      vi.mocked(sourceUpdateDefinition).mockResolvedValue(null);
      open("a", ["f"]);
      bundle.store.setState((s) => {
        const t = s.tabs.find((x) => x.id === "a");
        if (t?.kind === "query") t.persisted = true;
      });
      bundle.actions.addNewPreset("a", "filter");
      const { id } = added();
      await vi.advanceTimersByTimeAsync(IDLE);
      const stored = () =>
        JSON.parse(
          vi.mocked(sourceUpdateDefinition).mock.lastCall![0].definition,
        ) as QueryDefinition;
      expect(stored().filter.presets).toEqual(["f"]);
      // In force all the same.
      expect(live("a").filter.presets).toEqual(["f", id]);

      bundle.actions.patchPreset(id, { name: "mine" });
      bundle.actions.savePreset(id);
      expect(presetAdd).toHaveBeenCalledWith(
        expect.objectContaining({ id, name: "mine" }),
      );
      await vi.advanceTimersByTimeAsync(IDLE);
      expect(stored().filter.presets).toEqual(["f", id]);
    });

    it("keeps a saved sort in what's stored while an unsaved one is in force", async () => {
      vi.mocked(sourceUpdateDefinition).mockResolvedValue(null);
      open("a");
      bundle.store.setState((s) => {
        const t = s.tabs.find((x) => x.id === "a");
        if (t?.kind === "query") {
          t.persisted = true;
          t.saved = { ...t.saved, sort: { preset: "s" } };
          t.live = { ...t.live, sort: { preset: "s" } };
        }
      });
      bundle.actions.addNewPreset("a", "sort");
      await vi.advanceTimersByTimeAsync(IDLE);
      const def = JSON.parse(
        vi.mocked(sourceUpdateDefinition).mock.lastCall![0].definition,
      ) as QueryDefinition;
      expect(def.sort).toEqual({ preset: "s" });
      expect(live("a").sort).toEqual({ preset: added().id });
    });

    it("puts it back to unsaved if the backend turns it down", async () => {
      open("a");
      bundle.actions.addNewPreset("a", "filter");
      const { id } = added();
      bundle.actions.patchPreset(id, { name: "mine" });
      vi.mocked(presetAdd).mockRejectedValueOnce(new Error("no"));
      bundle.actions.savePreset(id);
      expect(bundle.store.getState().unsavedPresets).toEqual([]);
      await vi.advanceTimersByTimeAsync(0);
      const s = bundle.store.getState();
      expect(s.presets.map((p) => p.id)).toEqual(["f", "s"]);
      expect(s.unsavedPresets.map((p) => p.name)).toEqual(["mine"]);
      expect(live("a").filter.presets).toEqual([id]);
    });

    it("discarding takes it out of every page, though undo can bring it back", async () => {
      open("a");
      await vi.advanceTimersByTimeAsync(0);
      bundle.actions.addNewPreset("a", "filter");
      await vi.advanceTimersByTimeAsync(0);
      const { id } = added();
      bundle.actions.revertPreset(id);
      await vi.advanceTimersByTimeAsync(0);
      expect(live("a").filter.presets).toEqual([]);
      expect(bundle.store.getState().pages["a"]?.expandedPresets).toEqual([]);

      bundle.actions.undo("a");
      expect(live("a").filter.presets).toEqual([id]);
      expect(selectPreset(bundle.store.getState(), id)).toBeDefined();
    });

    it("goes when the last tab that could use it closes", async () => {
      open("a");
      await vi.advanceTimersByTimeAsync(0);
      bundle.actions.addNewPreset("a", "filter");
      bundle.actions.closeTab("a");
      expect(bundle.store.getState().unsavedPresets).toEqual([]);
    });

    it("only lists it in the menu of the page using it", () => {
      open("a");
      open("b");
      bundle.actions.addNewPreset("a", "filter");
      const ids = (tabId: string) =>
        selectPresetsFor(bundle.store.getState(), tabId, "filter").map(
          (p) => p.id,
        );
      expect(ids("a")).toEqual(["f", added().id]);
      expect(ids("b")).toEqual(["f"]);
    });

    it("survives a reload with the tabs using it", () => {
      const env = fakeEnv();
      const first = createAppStore(env);
      first.actions.openTab({
        id: "a",
        name: "a",
        definition: JSON.stringify({
          base: "track",
          filter: { custom: "", presets: [] },
        }),
      });
      first.actions.addNewPreset("a", "filter");
      const [unsaved] = first.store.getState().unsavedPresets;
      first.actions.patchPreset(unsaved.id, { definition: "title:mine" });
      const second = createAppStore(env);
      expect(second.store.getState().unsavedPresets).toEqual([
        expect.objectContaining({ id: unsaved.id, definition: "title:mine" }),
      ]);
    });
  });
});

describe("presetUsageLabel", () => {
  const users = (queries: number, playlists = 0) => [
    ...Array.from({ length: queries }, (_, i) => ({
      id: `q${i}`,
      kind: "query" as const,
      name: "",
    })),
    ...Array.from({ length: playlists }, (_, i) => ({
      id: `p${i}`,
      kind: "playlist" as const,
      name: "",
    })),
  ];

  it("counts queries and playlists", () => {
    expect(presetUsageLabel(users(0))).toBe("in 0 queries");
    expect(presetUsageLabel(users(1))).toBe("in 1 query");
    expect(presetUsageLabel(users(5))).toBe("in 5 queries");
    expect(presetUsageLabel(users(0, 1))).toBe("in 1 playlist");
    expect(presetUsageLabel(users(2, 3))).toBe("in 2 queries and 3 playlists");
  });
});

describe("presetUsers", () => {
  const def = (filterPresets: string[]) =>
    JSON.stringify({
      base: "track",
      filter: { custom: "", presets: filterPresets },
    });
  const source = (id: string, definition: string): Source => ({
    id,
    kind: "query",
    name: id,
    createdAt: 0,
    modifiedAt: 0,
    lastPlay: 0,
    definition,
    parent: null,
    position: 0,
    queryId: id,
    playlistId: null,
  });

  it("reads an open page by its working definition, the rest as stored", () => {
    const bundle = createAppStore(fakeEnv());
    // Open, and stored without the preset — but working on a definition with it.
    bundle.actions.openTab({ id: "open", name: "Open", definition: def([]) });
    bundle.actions.toggleFilterPreset("open", "p");
    const s = bundle.store.getState();
    const users = presetUsers(
      s.tabs,
      [
        source("open", def([])),
        source("stored", def(["p"])),
        source("other", def(["q"])),
      ],
      "p",
    );
    expect(users.map((u) => u.id)).toEqual(["open", "stored"]);
  });
});

describe("openRecordsTab", () => {
  const QUERY = {
    base: "credit",
    filter: `track:="t1"`,
    sort: "\\\\order",
    display: "$artist.name",
  };
  const preset = (
    id: string,
    section: "filter" | "sort" | "display",
    baseTable = "credit",
  ) => ({
    id,
    name: id,
    baseTable,
    section,
    definition: "",
    filterStrategy: "querydown" as const,
    isDefault: true,
    createdAt: 0,
    modifiedAt: 0,
  });

  it("opens an unsaved tab to the right of the given tab, and activates it", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    openQueryTab(bundle, "b");
    openQueryTab(bundle, "c");
    bundle.actions.selectTab("b");

    bundle.actions.openRecordsTab("b", QUERY);

    const s = bundle.store.getState();
    const opened = s.tabs[2];
    expect(s.tabs.map((t) => t.id)).toEqual(["a", "b", opened.id, "c"]);
    expect(s.activeTabId).toBe(opened.id);
    expect(opened.kind === "query" && opened.persisted).toBe(false);
    // Unsaved, so nameless until it's saved.
    expect(opened.name).toBe("");
  });

  it("uses the query's own filter, sort and display when the table has no default display", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.openRecordsTab("a", QUERY);
    const tab = bundle.store.getState().tabs[1];
    expect(tab.kind === "query" && tab.live).toEqual({
      base: "credit",
      filter: { custom: `track:="t1"`, presets: [] },
      sort: { custom: "\\\\order" },
      display: { custom: "$artist.name" },
    });
  });

  it("takes the table's default display preset, but none of its default filter or sort", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.store.setState((s) => {
      s.presets.push(
        preset("f", "filter"),
        preset("s", "sort"),
        preset("d-track", "display", "track"),
        preset("d", "display"),
      );
    });
    bundle.actions.openRecordsTab("a", QUERY);
    const tab = bundle.store.getState().tabs[1];
    expect(tab.kind === "query" && tab.live).toEqual({
      base: "credit",
      filter: { custom: `track:="t1"`, presets: [] },
      sort: { custom: "\\\\order" },
      display: { preset: "d" },
    });
  });
});

describe("showChildRecords", () => {
  const col = (name: string, type: string) => ({
    name,
    type,
    nullable: false,
  });
  const album = (id: string) => ({
    table: "album",
    key: [{ column: "id", value: id }],
  });

  function withSchema() {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.store.setState((s) => {
      s.schema.tables = [
        {
          name: "album",
          columns: [col("id", "UUID"), col("title", "VARCHAR")],
          uniqueConstraints: [["id"]],
        },
        {
          name: "track",
          columns: [
            col("id", "UUID"),
            { ...col("album", "UUID"), link: "album" },
            col("title", "VARCHAR"),
          ],
          uniqueConstraints: [["id"]],
        },
      ];
    });
    return bundle;
  }

  it("opens the albums' tracks in a tab beside the given one", () => {
    const bundle = withSchema();
    bundle.actions.showChildRecords(
      "a",
      "album",
      [album("x"), album("y"), album("x")],
      "track",
    );
    const s = bundle.store.getState();
    const tab = s.tabs[1];
    expect(s.activeTabId).toBe(tab.id);
    expect(tab.kind === "query" && tab.live.base).toBe("track");
    expect(tab.kind === "query" && tab.live.filter.custom).toBe(
      `[\n  album.id:="x"\n  album.id:="y"\n]`,
    );
  });

  it("does nothing when the schema has no such field", () => {
    const bundle = withSchema();
    bundle.actions.showChildRecords("a", "album", [album("x")], "credit");
    expect(bundle.store.getState().tabs).toHaveLength(1);
  });
});

describe("openRow", () => {
  const col = (name: string, type: string) => ({
    name,
    type,
    nullable: false,
  });

  /** A query of `base`, whose one row carries `table`'s key. */
  function withRow(base: string, table: string, full?: string) {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.store.setState((s) => {
      const tab = s.tabs[0];
      if (tab.kind === "query") {
        tab.live.base = base;
        tab.live.full = full ?? null;
      }
      s.schema.tables = [
        {
          name: "album",
          columns: [col("id", "UUID"), col("title", "VARCHAR")],
          uniqueConstraints: [["id"]],
        },
        {
          name: "track",
          columns: [
            col("id", "UUID"),
            { ...col("album", "UUID"), link: "album" },
            col("title", "VARCHAR"),
          ],
          uniqueConstraints: [["id"]],
        },
      ];
    });
    bundle.actions.setResults("a", buildResultFromStringRows([["x"]]), {
      records: [{ table, keyColumns: ["id"], keyIndices: [0] }],
    });
    return bundle;
  }

  const newTab = (bundle: AppStoreBundle) => {
    const tab = bundle.store.getState().tabs[1];
    return tab?.kind === "query" ? tab : undefined;
  };

  it("opens an album's tracks", () => {
    const bundle = withRow("album", "album");
    bundle.actions.openRow("a", 0);
    const tab = newTab(bundle);
    expect(tab?.live.base).toBe("track");
    expect(tab?.live.filter.custom).toBe(`album.id:="x"`);
    expect(bundle.store.getState().activeTabId).toBe(tab?.id);
  });

  it("opens an artist's albums", () => {
    const bundle = withRow("artist", "artist");
    bundle.actions.openRow("a", 0);
    const tab = newTab(bundle);
    expect(tab?.live.base).toBe("album");
    expect(tab?.live.filter.custom).toContain('"x"');
  });

  it("goes by the base a full query's text names", () => {
    const bundle = withRow("track", "album", "#album\n$id");
    bundle.actions.openRow("a", 0);
    expect(newTab(bundle)?.live.base).toBe("track");
    expect(newTab(bundle)?.live.filter.custom).toContain('"x"');
  });

  it("opens nothing for a row that only carries some other table's record", () => {
    const bundle = withRow("track", "album");
    bundle.actions.openRow("a", 0);
    expect(newTab(bundle)).toBeUndefined();
  });

  it("opens nothing for an album it can't identify", () => {
    const bundle = withRow("album", "track");
    bundle.actions.openRow("a", 0);
    expect(newTab(bundle)).toBeUndefined();
  });
});

describe("editSelectedRows", () => {
  /** Rows carrying a track, and all but the first an album too. */
  function withRows() {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setResults(
      "a",
      buildResultFromStringRows([
        ["t1", null],
        ["t2", "x"],
        ["t3", "x"],
      ]),
      {
        records: [
          { table: "album", keyColumns: ["id"], keyIndices: [1] },
          { table: "track", keyColumns: ["id"], keyIndices: [0] },
        ],
      },
    );
    return bundle;
  }
  const editor = (bundle: AppStoreBundle) =>
    bundle.store.getState().pages.a?.recordEditor;

  it("edits the selected rows' records, of the first one's first table", () => {
    const bundle = withRows();
    bundle.actions.clickRow("a", 2, { shift: false, ctrl: false });
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: true });
    bundle.actions.editSelectedRows("a");
    expect(editor(bundle)).toEqual({
      table: "album",
      records: [{ table: "album", key: [{ column: "id", value: "x" }] }],
    });
  });

  it("goes by the first row that has a record of any table", () => {
    const bundle = withRows();
    bundle.actions.clickRow("a", 0, { shift: false, ctrl: false });
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: true });
    bundle.actions.editSelectedRows("a");
    expect(editor(bundle)?.table).toBe("track");
    expect(editor(bundle)?.records).toHaveLength(2);
  });

  it("does nothing with no selection", () => {
    const bundle = withRows();
    bundle.actions.editSelectedRows("a");
    expect(editor(bundle)).toBeFalsy();
  });
});

describe("showArtistRecords", () => {
  const artist = (id: string) => ({
    table: "artist",
    key: [{ column: "id", value: id }],
  });
  const preset = (id: string, section: "filter" | "sort" | "display") => ({
    id,
    name: id,
    baseTable: "album",
    section,
    definition: "",
    filterStrategy: "querydown" as const,
    isDefault: true,
    createdAt: 0,
    modifiedAt: 0,
  });

  it("opens the artist's tracks in a tab beside the given one", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    openQueryTab(bundle, "b");
    bundle.actions.showArtistRecords("a", [artist("x")], "track");
    const s = bundle.store.getState();
    const tab = s.tabs[1];
    expect(s.tabs.map((t) => t.id)).toEqual(["a", tab.id, "b"]);
    expect(s.activeTabId).toBe(tab.id);
    expect(tab.kind === "query" && tab.live.base).toBe("track");
    expect(tab.kind === "query" && tab.live.filter).toEqual({
      custom: `++#credit{artist.id:="x"}`,
      presets: [],
    });
  });

  it("names the tab for what it lists", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.showArtistRecords("a", [artist("x")], "track");
    bundle.actions.showArtistRecords("a", [artist("x")], "album");
    expect(bundle.store.getState().tabs.map((t) => t.name)).toEqual([
      "a",
      "albums",
      "tracks",
    ]);
  });

  it("opens the artists' albums with the table's default sort and display, but not its default filter", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.store.setState((s) => {
      s.presets.push(preset("f", "filter"), preset("s", "sort"));
      s.presets.push(preset("d", "display"));
    });
    bundle.actions.showArtistRecords(
      "a",
      [artist("x"), artist("y"), artist("x")],
      "album",
    );
    const tab = bundle.store.getState().tabs[1];
    expect(tab.kind === "query" && tab.live).toEqual({
      base: "album",
      filter: {
        custom: `++#track{++#credit{[\n  artist.id:="x"\n  artist.id:="y"\n]}}`,
        presets: [],
      },
      sort: { preset: "s" },
      display: { preset: "d" },
    });
  });

  it("does nothing for artists with no id", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.showArtistRecords(
      "a",
      [{ table: "artist", key: [] }],
      "track",
    );
    expect(bundle.store.getState().tabs).toHaveLength(1);
  });
});

describe("loadRatings", () => {
  const loaded = [
    { id: "r1", value: "-1", symbol: "🗑️", description: "Skip" },
    { id: "r4", value: "2", symbol: "❤️", description: "Love" },
  ];
  const withSchema = () => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.setSchemaJson("{}");
    return bundle;
  };

  beforeEach(() => {
    vi.mocked(fetchRatings).mockReset();
    vi.mocked(fetchRatings).mockResolvedValue(loaded);
  });

  it("loads the vocabulary once, however often the menu is raised", async () => {
    const bundle = withSchema();
    bundle.actions.loadRatings();
    bundle.actions.loadRatings();
    await vi.waitFor(() =>
      expect(bundle.store.getState().ratings).toEqual({
        status: "ready",
        data: loaded,
      }),
    );
    bundle.actions.loadRatings();
    expect(fetchRatings).toHaveBeenCalledTimes(1);
  });

  it("waits for the schema the query compiles against", () => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.loadRatings();
    expect(fetchRatings).not.toHaveBeenCalled();
    expect(bundle.store.getState().ratings.status).toBe("loading");
  });

  it("lets the next raise retry after a failure", async () => {
    vi.mocked(fetchRatings).mockRejectedValueOnce(new Error("nope"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bundle = withSchema();
    bundle.actions.loadRatings();
    await vi.waitFor(() =>
      expect(bundle.store.getState().ratings.status).toBe("error"),
    );
    bundle.actions.loadRatings();
    await vi.waitFor(() =>
      expect(bundle.store.getState().ratings.status).toBe("ready"),
    );
    expect(fetchRatings).toHaveBeenCalledTimes(2);
  });
});

describe("rateTracks", () => {
  const track = (id: string) => ({
    table: "track",
    key: [{ column: "id", value: id }],
  });

  beforeEach(() => {
    vi.mocked(dml).mockClear();
  });

  it("updates every selected track, each record once", async () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.rateTracks(
      "a",
      [track("t1"), track("t2"), track("t1")],
      "r4",
    );
    await vi.waitFor(() => expect(dml).toHaveBeenCalledTimes(1));
    expect(vi.mocked(dml).mock.calls[0][0]).toEqual({
      operations: [
        {
          id: "rating1",
          operation: "update",
          table: "track",
          where: { id: "t1" },
          values: { rating: "r4" },
        },
        {
          id: "rating2",
          operation: "update",
          table: "track",
          where: { id: "t2" },
          values: { rating: "r4" },
        },
      ],
    });
  });

  it("writes nothing for records that identify nothing", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.rateTracks("a", [{ table: "track", key: [] }], "r4");
    expect(dml).not.toHaveBeenCalled();
  });
});

describe("saveSetting", () => {
  it("stores a real customization with settingSet, and re-runs open query tabs", () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");

    bundle.actions.saveSetting("querydown_prelude", "custom prelude");

    expect(settingSet).toHaveBeenCalledWith({
      key: "querydown_prelude",
      value: "custom prelude",
    });
    // Re-run is triggered synchronously: `runQuery` flips the page's `running`
    // to `true` before its async body ever awaits anything.
    expect(bundle.store.getState().pages["a"]?.running).toBe(true);
  });

  it("stores a value equal to the default as a deletion, not a setSet", () => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.saveSetting("querydown_prelude", "custom prelude");
    vi.mocked(settingSet).mockClear();

    bundle.actions.saveSetting(
      "querydown_prelude",
      SETTINGS.querydown_prelude.default,
    );

    expect(settingDelete).toHaveBeenCalledWith({ key: "querydown_prelude" });
    expect(settingSet).not.toHaveBeenCalled();
    expect(
      bundle.store.getState().settingOverrides["querydown_prelude"],
    ).toBeUndefined();
  });
});

describe("logging", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is off by default, and logs nothing then", () => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.log("app", "Something happened");
    const s = bundle.store.getState();
    expect(s.logging).toBe(false);
    expect(s.logEntries).toEqual([]);
  });

  it("starts with where the app is running, and stops with an entry saying so", () => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.startLogging();
    bundle.actions.log("server", "A request failed", ["500"]);
    bundle.actions.stopLogging();
    bundle.actions.log("app", "Not logged");
    const s = bundle.store.getState();
    expect(s.logging).toBe(false);
    expect(
      s.logEntries.map((e) => [e.source, e.message, e.details ?? []]),
    ).toEqual([
      ["app", "Logging started", ["Test environment"]],
      ["server", "A request failed", ["500"]],
      ["app", "Logging stopped", []],
    ]);
  });

  it("is kept across a reload, on, until it's turned off", () => {
    vi.useFakeTimers();
    const env = fakeEnv();
    const before = createAppStore(env);
    before.actions.startLogging();
    before.actions.log("page", "The app went into the background");
    before.actions.flushLog();

    const after = createAppStore(env);
    const s = after.store.getState();
    expect(s.logging).toBe(true);
    expect(s.logEntries.map((e) => e.message)).toEqual([
      "Logging started",
      "The app went into the background",
      "The app loaded, with logging on",
    ]);
    // Ids carry on from where the last page left off.
    expect(new Set(s.logEntries.map((e) => e.id)).size).toBe(3);
  });

  it("saves in batches, not on every entry", () => {
    vi.useFakeTimers();
    const env = fakeEnv();
    const bundle = createAppStore(env);
    bundle.actions.startLogging();
    expect(env.storage.getItem("log")).toBeNull();
    vi.advanceTimersByTime(5000);
    expect(JSON.parse(env.storage.getItem("log")!)).toHaveLength(1);
  });

  it("empties on Clear, and carries on logging if it's on", () => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.startLogging();
    bundle.actions.log("app", "Something happened");
    bundle.actions.clearLog();
    expect(bundle.store.getState().logEntries.map((e) => e.message)).toEqual([
      "Log cleared",
    ]);

    bundle.actions.stopLogging();
    bundle.actions.clearLog();
    expect(bundle.store.getState().logEntries).toEqual([]);
  });

  it("copies the log as text, and says so", async () => {
    const env = fakeEnv();
    const bundle = createAppStore(env);
    bundle.actions.startLogging();
    bundle.actions.copyLog();
    await Promise.resolve();
    expect(env.writeClipboardText).toHaveBeenCalledWith(
      expect.stringMatching(
        /^RadioCrate log: 1 entry,[^]*App {7}Logging started\n {24}Test environment$/,
      ),
    );
    expect(bundle.store.getState().toast?.text).toBe(
      "Copied the log (1 entry)",
    );
  });

  it("logs failed requests to the server, even those the error bar ignores", () => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.startLogging();
    bundle.actions.reportRpcFailure("app.version", new Error("offline"));
    expect(bundle.store.getState().logEntries.at(-1)).toMatchObject({
      source: "server",
      message: "A request to the server failed: app.version",
      details: ["offline"],
    });
  });

  it("opens its page as one tab", () => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.openLogTab();
    bundle.actions.openLogTab();
    const s = bundle.store.getState();
    expect(s.tabs.map((t) => t.id)).toEqual([LOG_TAB_ID]);
    expect(s.activeTabId).toBe(LOG_TAB_ID);
  });
});

describe("prelude editor", () => {
  it("opens in the Data structure tab, whose closing drops its edit", () => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.openStructureTab("prelude");
    bundle.actions.openStructureTab("prelude");
    let s = bundle.store.getState();
    expect(s.tabs.map((t) => t.id)).toEqual([STRUCTURE_TAB_ID]);
    expect(s.activeTabId).toBe(STRUCTURE_TAB_ID);
    expect(s.structure.expanded[PRELUDE_ITEM]).toBe(true);

    bundle.actions.editPrelude("custom prelude");
    expect(bundle.store.getState().preludeDraft).toBe("custom prelude");
    bundle.actions.closeTab(STRUCTURE_TAB_ID);
    s = bundle.store.getState();
    expect(s.tabs).toEqual([]);
    expect(s.preludeDraft).toBeNull();
  });

  it("holds no edit while the text is the prelude in force", () => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.editPrelude("custom prelude");
    bundle.actions.editPrelude(SETTINGS.querydown_prelude.default);
    expect(bundle.store.getState().preludeDraft).toBeNull();
  });

  it("saves its edit as the prelude, and then holds none", () => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.editPrelude("custom prelude");
    bundle.actions.savePrelude();

    expect(settingSet).toHaveBeenCalledWith({
      key: "querydown_prelude",
      value: "custom prelude",
    });
    const s = bundle.store.getState();
    expect(s.settingOverrides["querydown_prelude"]).toBe("custom prelude");
    expect(s.preludeDraft).toBeNull();
  });

  it("discards its edit, saving nothing", () => {
    vi.mocked(settingSet).mockClear();
    const bundle = createAppStore(fakeEnv());
    bundle.actions.editPrelude("custom prelude");
    bundle.actions.discardPrelude();

    expect(settingSet).not.toHaveBeenCalled();
    const s = bundle.store.getState();
    expect(s.settingOverrides["querydown_prelude"]).toBeUndefined();
    expect(s.preludeDraft).toBeNull();
  });
});

describe("rescanCollection", () => {
  it("holds `rescanning` for the length of the call, then clears it", async () => {
    let finish!: () => void;
    vi.mocked(collectionRescan).mockReturnValueOnce(
      new Promise<null>((resolve) => {
        finish = () => resolve(null);
      }),
    );
    const bundle = createAppStore(fakeEnv());

    const done = bundle.actions.rescanCollection();
    expect(bundle.store.getState().rescanning).toBe(true);

    finish();
    await done;
    expect(bundle.store.getState().rescanning).toBe(false);
  });

  it("ignores a second request while one is in flight", async () => {
    let finish!: () => void;
    vi.mocked(collectionRescan).mockClear();
    vi.mocked(collectionRescan).mockReturnValueOnce(
      new Promise<null>((resolve) => {
        finish = () => resolve(null);
      }),
    );
    const bundle = createAppStore(fakeEnv());

    const done = bundle.actions.rescanCollection();
    await bundle.actions.rescanCollection();
    expect(collectionRescan).toHaveBeenCalledTimes(1);
    // The one that did nothing still resolved, and left the running scan alone.
    expect(bundle.store.getState().rescanning).toBe(true);

    finish();
    await done;
  });

  it("resolves and clears `rescanning` when the scan fails", async () => {
    vi.mocked(collectionRescan).mockRejectedValueOnce(new Error("no such dir"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const bundle = createAppStore(fakeEnv());

    // Resolves rather than rejects: the menu closes on a failed scan too (the
    // error bar is what reports it).
    await bundle.actions.rescanCollection();

    expect(bundle.store.getState().rescanning).toBe(false);
  });
});

describe("a debounced edit", () => {
  it("fires exactly one run after a burst of keystrokes", async () => {
    vi.useFakeTimers();
    try {
      const bundle = createAppStore(fakeEnv());
      openQueryTab(bundle, "a");
      bundle.actions.setSchemaJson("{}");
      vi.mocked(runSql).mockClear();

      bundle.actions.setFilterCustom("a", "f");
      bundle.actions.setFilterCustom("a", "fo");
      bundle.actions.setFilterCustom("a", "foo");

      await vi.advanceTimersByTimeAsync(300);

      expect(runSql).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a problem with the query", () => {
  let bundle: AppStoreBundle;
  const diagnostic = () => bundle.store.getState().pages.a?.diagnostic ?? null;
  const problem = (reason: string): QueryDiagnostic => ({
    kind: "syntax",
    reason,
    hint: null,
    origin: { kind: "custom", section: "filter" },
    source: "title:",
    range: { start: 6, end: 6 },
    notes: [],
  });
  /** Makes the next compiles fail with `reason`, until `compiles()`. */
  const failsWith = (reason: string) =>
    vi.mocked(compileSavedQuery).mockImplementation(() => {
      throw new DiagnosticError(problem(reason));
    });
  const compiles = () =>
    vi.mocked(compileSavedQuery).mockImplementation(() => ({
      sql: "select 1",
      columnAnnotations: [],
      queryAnnotation: null,
    }));

  beforeEach(() => {
    vi.useFakeTimers();
    bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setSchemaJson("{}");
    vi.mocked(runSql).mockClear();
  });
  afterEach(() => {
    compiles();
    vi.mocked(runSql).mockReset();
    vi.mocked(runSql).mockResolvedValue({} as never);
    bundle.dispose();
    vi.useRealTimers();
  });

  it("isn't run, and shows once the typing pauses", async () => {
    failsWith("Expected a value.");
    bundle.actions.setFilterCustom("a", "title:");
    expect(diagnostic()).toBeNull();
    expect(bundle.store.getState().pages.a?.runFailed).toBe(true);

    await vi.advanceTimersByTimeAsync(DIAGNOSTIC_SETTLE_MS);
    expect(diagnostic()?.reason).toBe("Expected a value.");
    expect(runSql).not.toHaveBeenCalled();
  });

  it("waits again for each keystroke that changes it", async () => {
    failsWith("Expected a value.");
    bundle.actions.setFilterCustom("a", "title:");
    await vi.advanceTimersByTimeAsync(DIAGNOSTIC_SETTLE_MS - 100);
    failsWith("Unterminated string.");
    bundle.actions.setFilterCustom("a", 'title:"');
    await vi.advanceTimersByTimeAsync(DIAGNOSTIC_SETTLE_MS - 100);
    expect(diagnostic()).toBeNull();
    await vi.advanceTimersByTimeAsync(100);
    expect(diagnostic()?.reason).toBe("Unterminated string.");
  });

  it("follows the same problem along without waiting", async () => {
    failsWith("Unterminated string.");
    bundle.actions.setFilterCustom("a", 'title:"');
    await vi.advanceTimersByTimeAsync(DIAGNOSTIC_SETTLE_MS);
    const first = diagnostic();
    bundle.actions.setFilterCustom("a", 'title:"x');
    expect(diagnostic()).not.toBe(first);
    expect(diagnostic()?.reason).toBe("Unterminated string.");
  });

  it("clears the moment the text is fixed, and runs it", async () => {
    failsWith("Expected a value.");
    bundle.actions.setFilterCustom("a", "title:");
    await vi.advanceTimersByTimeAsync(DIAGNOSTIC_SETTLE_MS);
    compiles();
    bundle.actions.setFilterCustom("a", "title:x");
    expect(diagnostic()).toBeNull();
    await vi.advanceTimersByTimeAsync(300);
    expect(runSql).toHaveBeenCalledTimes(1);
  });

  it("never shows one fixed before the typing paused", async () => {
    failsWith("Expected a value.");
    bundle.actions.setFilterCustom("a", "title:");
    compiles();
    bundle.actions.setFilterCustom("a", "title:x");
    await vi.advanceTimersByTimeAsync(DIAGNOSTIC_SETTLE_MS);
    expect(diagnostic()).toBeNull();
  });

  it("shows at once when a run turns it up", async () => {
    failsWith("Column `nope` not found within table `track`.");
    bundle.actions.runQuery("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(diagnostic()?.reason).toMatch(/nope/);
  });

  it("isn't made of a query that's only incomplete", async () => {
    vi.mocked(compileSavedQuery).mockImplementation(() => {
      throw definitionError("incomplete", "No base table selected.");
    });
    bundle.actions.runQuery("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(diagnostic()).toBeNull();
    expect(bundle.store.getState().pages.a?.runFailed).toBe(true);
  });

  it("shows the database's refusal until a run succeeds", async () => {
    vi.mocked(runSql).mockRejectedValueOnce(
      new Error("400 Binder Error: no such function"),
    );
    bundle.actions.runQuery("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(diagnostic()).toMatchObject({
      kind: "run",
      reason: "Binder Error: no such function",
    });

    // The text compiling again says nothing about what the database makes of it.
    bundle.actions.setFilterCustom("a", "x");
    expect(diagnostic()?.kind).toBe("run");
    await vi.advanceTimersByTimeAsync(300);
    expect(diagnostic()).toBeNull();
  });
});

describe("a new query", () => {
  let bundle: AppStoreBundle;
  let id: string;
  const running = () => bundle.store.getState().pages[id]?.running ?? false;
  const pristine = () => selectIsPristine(bundle.store.getState(), id);

  beforeEach(async () => {
    vi.useFakeTimers();
    bundle = createAppStore(fakeEnv());
    // `setBase` waits for the presets (none, here).
    await bundle.actions.loadPresets();
    bundle.actions.newQueryTab();
    id = bundle.store.getState().activeTabId!;
  });
  afterEach(() => {
    bundle.dispose();
    vi.useRealTimers();
  });

  it("opens its filter builder and asks it for the caret", () => {
    const s = bundle.store.getState();
    expect(s.pages[id]?.builderSection).toBe("filter");
    expect(s.builderFocus).toMatchObject({ tabId: id, section: "filter" });
  });

  it("isn't run when it's first viewed", () => {
    expect(pristine()).toBe(true);
    bundle.actions.ensureRun(id);
    expect(running()).toBe(false);
  });

  it("is touched, and run, by picking another base", () => {
    bundle.actions.setBase(id, "album");
    expect(selectQueryTab(bundle.store.getState(), id)?.live.base).toBe(
      "album",
    );
    expect(pristine()).toBe(false);
    expect(running()).toBe(true);
  });

  it("isn't touched by re-picking the base it already has", () => {
    bundle.actions.setBase(id, "track");
    expect(pristine()).toBe(true);
    expect(running()).toBe(false);
  });

  it("isn't re-run by a setting change", () => {
    bundle.actions.saveSetting("querydown_prelude", "custom prelude");
    expect(running()).toBe(false);
    expect(pristine()).toBe(true);
  });

  it("is touched by an edit, and runs from then on", async () => {
    bundle.actions.setSchemaJson("{}");
    vi.mocked(runSql).mockClear();
    bundle.actions.setFilterCustom(id, "jazz");
    expect(pristine()).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    expect(runSql).toHaveBeenCalledTimes(1);
  });

  it('is touched by a run ("Show all results")', () => {
    bundle.actions.runQuery(id);
    expect(running()).toBe(true);
    expect(pristine()).toBe(false);
  });

  it("rebases and runs like any other once touched", () => {
    bundle.actions.runQuery(id);
    bundle.actions.setBase(id, "album");
    expect(running()).toBe(true);
  });
});

// "New query" doesn't wait for `preset.list`, so a quick click opens a query
// seeded from no presets at all.
describe("a new query opened before the presets load", () => {
  const preset = (
    id: string,
    section: "filter" | "sort" | "display",
    baseTable = "track",
  ) => ({
    id,
    name: id,
    baseTable,
    section,
    definition: "",
    filterStrategy: "querydown" as const,
    isDefault: true,
    createdAt: 0,
    modifiedAt: 0,
  });
  const PRESETS = [
    preset("f", "filter"),
    preset("s", "sort"),
    preset("d", "display"),
    preset("d-album", "display", "album"),
  ];
  const DEFAULTS: QueryDefinition = {
    base: "track",
    filter: { custom: "", presets: ["f"] },
    sort: { preset: "s" },
    display: { preset: "d" },
  };

  let bundle: AppStoreBundle;
  let id: string;
  const tab = () => selectQueryTab(bundle.store.getState(), id)!;
  /** `preset.list` answering with `presets`. */
  const land = async (presets = PRESETS) => {
    vi.mocked(presetList).mockResolvedValueOnce(presets);
    await bundle.actions.loadPresets();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(sourceUpdateDefinition).mockReset();
    vi.mocked(sourceUpdateDefinition).mockResolvedValue(null);
    vi.mocked(runSql).mockClear();
    bundle = createAppStore(fakeEnv());
    expect(bundle.store.getState().presetsStatus).toBe("loading");
    bundle.actions.newQueryTab();
    id = bundle.store.getState().activeTabId!;
  });
  afterEach(() => {
    bundle.dispose();
    vi.useRealTimers();
  });

  it("gets its table's defaults once they land, still untouched and unrun", async () => {
    expect(tab().live.display).toEqual({ custom: "" });
    await land();
    expect(tab().live).toEqual(DEFAULTS);
    expect(selectIsPristine(bundle.store.getState(), id)).toBe(true);
    expect(runSql).not.toHaveBeenCalled();
  });

  it("moves its baseline with them, so it doesn't read as changed", async () => {
    await land();
    expect(tab().saved).toEqual(DEFAULTS);
    expect(tab().saved).not.toBe(tab().live);
    expect(selectCanUndo(bundle.store.getState(), id)).toBe(false);
  });

  it("gets the defaults of the table it's on", async () => {
    bundle.actions.newQueryTab();
    const other = bundle.store.getState().activeTabId!;
    // Moved onto another table in the store alone, as a tab restored that way
    // would be: `setBase` would touch it.
    bundle.store.setState((s) => {
      const t = s.tabs.find((x) => x.id === other);
      if (t?.kind === "query") t.live.base = t.saved.base = "album";
    });
    await land();
    expect(selectQueryTab(bundle.store.getState(), other)?.live).toEqual({
      base: "album",
      filter: { custom: "", presets: [] },
      // The app's own default, where the user has none.
      sort: { preset: "builtin:album/sort/artist-year" },
      display: { preset: "d-album" },
    });
    expect(tab().live).toEqual(DEFAULTS);
  });

  it("keeps what the user wrote in it before they landed", async () => {
    bundle.actions.setFilterCustom(id, "jazz");
    await land();
    expect(tab().live).toEqual({
      base: "track",
      filter: { custom: "jazz", presets: [] },
      sort: { custom: "" },
      display: { custom: "" },
    });
  });

  it("is left as it is when it was opened after them", async () => {
    await land([]);
    bundle.actions.newQueryTab();
    const later = bundle.store.getState().activeTabId!;
    // The Explorer's refresh brings a default the first list didn't have.
    await land();
    expect(
      selectQueryTab(bundle.store.getState(), later)?.live.display,
    ).toEqual({ preset: "builtin:track/display/basic" });
  });

  it("is seeded once the list lands after a failed attempt", async () => {
    vi.mocked(presetList).mockRejectedValueOnce(new Error("offline"));
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    await bundle.actions.loadPresets();
    expect(bundle.store.getState().presetsStatus).toBe("error");
    await land();
    expect(tab().live).toEqual(DEFAULTS);
  });

  it("saved before they landed, saves the defaults as an edit", async () => {
    bundle.actions.saveQuery(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(tab().persisted).toBe(true);
    await land();
    expect(tab().live).toEqual(DEFAULTS);
    await vi.advanceTimersByTimeAsync(5000);
    const written = vi
      .mocked(sourceUpdateDefinition)
      .mock.calls.map(([p]) => JSON.parse(p.definition) as unknown);
    expect(written).toEqual([DEFAULTS]);
    expect(tab().saved).toEqual(DEFAULTS);
  });
});

// The presets arrive with `preset.list`, which nothing waits for at boot. The
// actions that read a definition out of them, once, do nothing until then:
// against none, they'd drop or never fill in what the presets say.
describe("before the presets load", () => {
  const preset = (
    id: string,
    section: "filter" | "sort" | "display",
    definition: string,
    baseTable = "track",
  ) => ({
    id,
    name: id,
    baseTable,
    section,
    definition,
    filterStrategy: "querydown" as const,
    isDefault: true,
    createdAt: 0,
    modifiedAt: 0,
  });
  const PRESETS = [
    preset("f", "filter", "rating:>0"),
    preset("s", "sort", "\\title"),
    preset("d", "display", "title artist"),
    preset("d-album", "display", "title year", "album"),
  ];
  const PRESET_QUERY: QueryDefinition = {
    base: "track",
    filter: { custom: "jazz", presets: ["f"] },
    sort: { preset: "s" },
    display: { preset: "d" },
  };

  let bundle: AppStoreBundle;
  let id: string;
  const state = () => bundle.store.getState();
  const tab = () => selectQueryTab(state(), id)!;
  /** `preset.list` answering with `presets`. */
  const land = async (presets = PRESETS) => {
    vi.mocked(presetList).mockResolvedValueOnce(presets);
    await bundle.actions.loadPresets();
  };

  beforeEach(() => {
    vi.useFakeTimers();
    bundle = createAppStore(fakeEnv());
    expect(state().presetsStatus).toBe("loading");
    bundle.actions.newQueryTab();
    id = state().activeTabId!;
  });
  afterEach(() => {
    bundle.dispose();
    vi.useRealTimers();
  });

  /** Puts `def` on the tab, as a saved query that names presets opens. */
  const holding = (def: QueryDefinition) =>
    bundle.store.setState((s) => {
      const t = s.tabs.find((x) => x.id === id);
      if (t?.kind === "query") {
        t.live = castDraft(cloneDefinition(def));
        t.saved = castDraft(cloneDefinition(def));
        t.pristine = undefined;
      }
    });

  describe("Full Querydown", () => {
    it("leaves a query naming presets as it is", () => {
      holding(PRESET_QUERY);
      bundle.actions.convertToFull(id);
      expect(tab().live).toEqual(PRESET_QUERY);
      expect(state().pages[id]?.fullEditorOpen).toBe(false);
    });

    it("inlines the presets once they've landed", async () => {
      holding(PRESET_QUERY);
      bundle.actions.convertToFull(id);
      await land();
      bundle.actions.convertToFull(id);
      expect(tab().live.full).toBe(
        "#track\njazz\nrating:>0\n\\title\ntitle artist",
      );
      expect(state().pages[id]?.fullEditorOpen).toBe(true);
    });

    it("still opens the editor of a query that's already full", () => {
      holding({ ...PRESET_QUERY, full: "#track" });
      bundle.actions.convertToFull(id);
      expect(tab().live.full).toBe("#track");
      expect(state().pages[id]?.fullEditorOpen).toBe(true);
    });
  });

  describe("picking a base", () => {
    it("leaves the query on its table", () => {
      bundle.actions.setBase(id, "album");
      expect(tab().live.base).toBe("track");
      expect(selectIsPristine(state(), id)).toBe(true);
    });

    it("gives it the new table's defaults once they've landed", async () => {
      await land();
      bundle.actions.setBase(id, "album");
      expect(tab().live).toEqual({
        base: "album",
        filter: { custom: "", presets: [] },
        sort: { preset: "builtin:album/sort/artist-year" },
        display: { preset: "d-album" },
      });
    });
  });

  describe("opening all of a table's records", () => {
    it("opens no tab", () => {
      const tabs = state().tabs.length;
      bundle.actions.openTableRecords("album");
      expect(state().tabs).toHaveLength(tabs);
      expect(state().activeTabId).toBe(id);
    });

    it("opens it on the table's defaults once they've landed", async () => {
      await land();
      bundle.actions.openTableRecords("album");
      expect(selectQueryTab(state(), state().activeTabId!)?.live).toEqual({
        base: "album",
        filter: { custom: "", presets: [] },
        sort: { preset: "builtin:album/sort/artist-year" },
        display: { preset: "d-album" },
      });
    });
  });
});

describe("a superseded run token", () => {
  it("loses even if its lineage analysis resolves last", async () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setSchemaJson("{}");

    const resolvers: Array<(value: number) => void> = [];
    vi.mocked(analyzeColumnSources).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve as (value: unknown) => void);
        }),
    );

    bundle.actions.runQuery("a"); // run 1
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));
    bundle.actions.runQuery("a"); // run 2 — supersedes run 1's token
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));

    // Run 2's analysis lands first.
    resolvers[1](2);
    await vi.waitFor(() =>
      expect(bundle.store.getState().pages["a"]?.lineage?.trackIdColumn).toBe(
        2,
      ),
    );

    // Run 1's (stale) analysis lands after — it must not win the race.
    resolvers[0](1);
    await new Promise((r) => setTimeout(r, 0));
    expect(bundle.store.getState().pages["a"]?.lineage?.trackIdColumn).toBe(2);
  });
});

describe("a run in a schema with attachment fields", () => {
  // `$album.cover`'s lineage, and its `title`'s beside it.
  const SOURCES = [
    [{ table: "album", column: "cover" }],
    [{ table: "album", column: "title" }],
  ];

  beforeEach(() => {
    vi.mocked(compileSavedQuery).mockReturnValue({
      sql: "select 1",
      columnAnnotations: [],
      queryAnnotation: null,
    });
    vi.mocked(buildResultFromArrow).mockClear();
    vi.mocked(buildResultFromArrow).mockReturnValue(
      buildResultFromStringRows([["c", "t"]]),
    );
    vi.mocked(runSql).mockClear();
    vi.mocked(analyzeColumnSources).mockReset();
    vi.mocked(trackIdColumn).mockReturnValue(undefined);
  });

  afterEach(() => {
    vi.mocked(runSql).mockImplementation(() => Promise.resolve({} as never));
    vi.mocked(analyzeColumnSources).mockReset();
    vi.mocked(trackIdColumn).mockImplementation(
      (sources: unknown) => sources as number | undefined,
    );
  });

  /** Holds `runSql`'s answer until `release` is called. */
  function holdRows() {
    let release = () => {};
    vi.mocked(runSql).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({} as never);
        }),
    );
    return () => release();
  }

  it("starts the analysis as the query is sent, and lands the rows with it", async () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setSchemaJson(FIXTURE_ATTACHMENT_SCHEMA_JSON);
    const release = holdRows();
    let traced: (sources: unknown) => void = () => {};
    vi.mocked(analyzeColumnSources).mockImplementation(
      () =>
        new Promise((resolve) => {
          traced = resolve as (value: unknown) => void;
        }),
    );

    bundle.actions.runQuery("a");
    // Asked before the rows are in.
    await vi.waitFor(() => expect(analyzeColumnSources).toHaveBeenCalled());
    expect(runSql).toHaveBeenCalled();
    release();
    await new Promise((r) => setTimeout(r, 0));
    // The rows wait for the analysis.
    expect(bundle.store.getState().pages["a"]?.result).toBeUndefined();

    traced(SOURCES);
    await vi.waitFor(() =>
      expect(bundle.store.getState().pages["a"]?.result).toBeDefined(),
    );
    // The cover's column is the attachment field's: it shows thumbnails
    // unless annotated otherwise.
    expect(vi.mocked(buildResultFromArrow).mock.calls[0][2]).toEqual(
      new Set([0]),
    );
    // And what the rows are landed with them.
    expect(bundle.store.getState().pages["a"]?.lineage).toEqual({
      trackIdColumn: undefined,
      records: [],
    });
  });

  it("lands the rows with no thumbnails when the analysis fails", async () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setSchemaJson(FIXTURE_ATTACHMENT_SCHEMA_JSON);
    vi.mocked(analyzeColumnSources).mockResolvedValue(undefined);
    bundle.actions.runQuery("a");
    await vi.waitFor(() =>
      expect(bundle.store.getState().pages["a"]?.result).toBeDefined(),
    );
    expect(vi.mocked(buildResultFromArrow).mock.calls[0][2]).toBeUndefined();
    expect(bundle.store.getState().pages["a"]?.lineage).toBeUndefined();
  });

  it("doesn't wait on the analysis without attachment fields", async () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setSchemaJson(FIXTURE_SCHEMA_JSON);
    // An analysis that never finishes holds nothing up.
    vi.mocked(analyzeColumnSources).mockImplementation(
      () => new Promise(() => {}),
    );
    const release = holdRows();
    bundle.actions.runQuery("a");
    await vi.waitFor(() => expect(runSql).toHaveBeenCalled());
    // Not asked until the rows are in.
    expect(analyzeColumnSources).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() =>
      expect(bundle.store.getState().pages["a"]?.result).toBeDefined(),
    );
    expect(vi.mocked(buildResultFromArrow).mock.calls[0][2]).toBeUndefined();
    expect(analyzeColumnSources).toHaveBeenCalled();
  });
});

describe("a refresh", () => {
  // A re-run is a refresh when it compiles to the SQL the rows on screen came
  // from, so each test here drives `compileSavedQuery` (already mocked at the
  // top of the file) and takes the rows that come back from
  // `buildResultFromArrow`. `analyzeColumnSources` is put back to its
  // file-level default (resolving to nothing, so no lineage lands), which an
  // earlier test in this file replaces with a promise it never settles.
  beforeEach(() => {
    vi.mocked(analyzeColumnSources).mockResolvedValue(undefined);
    vi.mocked(compileSavedQuery).mockReturnValue({
      sql: "select 1",
      columnAnnotations: [],
      queryAnnotation: null,
    });
    vi.mocked(buildResultFromArrow).mockReturnValue(
      buildResultFromStringRows([["1"], ["2"], ["3"]]),
    );
  });

  /** Runs `tabId`'s query and waits for its rows to land. */
  async function run(bundle: AppStoreBundle, tabId: string) {
    bundle.actions.runQuery(tabId);
    await vi.waitFor(() =>
      expect(bundle.store.getState().pages[tabId]?.running).toBe(false),
    );
  }

  /** A tab that has run its query once, with a row selected, multi-select on,
   * the results scrolled, and the record editor open on the selected row. */
  async function tabWithRowsInUse(): Promise<AppStoreBundle> {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setSchemaJson("{}");
    await run(bundle, "a");
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    bundle.actions.setMultiSelect("a", true);
    bundle.actions.setResultsScroll("a", 420);
    bundle.actions.setRecordEditorRecords("a", "track", [
      { table: "track", key: [{ column: "id", value: "2" }] },
    ]);
    return bundle;
  }

  it("lands its rows under the selection, the editor and the scroll position", async () => {
    const bundle = await tabWithRowsInUse();

    await run(bundle, "a"); // the Refresh button: same query, same SQL

    const page = bundle.store.getState().pages["a"];
    expect(page?.resultIsRefresh).toBe(true);
    expect([...(page?.selection?.rows ?? [])]).toEqual([1]);
    expect(page?.multiSelect).toBe(true);
    expect(page?.scrollOffset).toBe(420);
    expect(page?.recordEditor?.records).toEqual([
      { table: "track", key: [{ column: "id", value: "2" }] },
    ]);
  });

  it("sweeps all of it away when the query itself changed", async () => {
    const bundle = await tabWithRowsInUse();

    vi.mocked(compileSavedQuery).mockReturnValue({
      sql: "select 2",
      columnAnnotations: [],
      queryAnnotation: null,
    });
    await run(bundle, "a");

    const page = bundle.store.getState().pages["a"];
    expect(page?.resultIsRefresh).toBe(false);
    expect(page?.selection).toBeUndefined();
    expect(page?.multiSelect).toBe(false);
    expect(page?.scrollOffset).toBe(0);
    // The editor outlives the selection it was standing on: the rows moved,
    // the user didn't put them down.
    bundle.actions.resyncRecordEditors();
    expect(bundle.store.getState().pages["a"]?.recordEditor?.records).toEqual([
      { table: "track", key: [{ column: "id", value: "2" }] },
    ]);
  });

  it("keeps the editor open when it trims the selection to nothing", async () => {
    const bundle = await tabWithRowsInUse();

    vi.mocked(buildResultFromArrow).mockReturnValue(
      buildResultFromStringRows([["1"]]),
    );
    await run(bundle, "a");
    bundle.actions.resyncRecordEditors();

    const page = bundle.store.getState().pages["a"];
    expect(page?.selection).toBeUndefined();
    expect(page?.recordEditor?.records).toEqual([
      { table: "track", key: [{ column: "id", value: "2" }] },
    ]);
  });

  it("leaves deselecting to close the editor once rows are selected again", async () => {
    const bundle = await tabWithRowsInUse();

    vi.mocked(compileSavedQuery).mockReturnValue({
      sql: "select 2",
      columnAnnotations: [],
      queryAnnotation: null,
    });
    await run(bundle, "a");
    bundle.actions.resyncRecordEditors();
    bundle.actions.clickRow("a", 0, { shift: false, ctrl: false });
    bundle.actions.resyncRecordEditors();
    bundle.actions.clickRow("a", 0, { shift: false, ctrl: true });
    bundle.actions.resyncRecordEditors();

    expect(bundle.store.getState().pages["a"]?.recordEditor).toBeNull();
  });

  it("drops only the selected rows the re-run came back too short for", async () => {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setSchemaJson("{}");
    await run(bundle, "a");
    bundle.actions.clickRow("a", 0, { shift: false, ctrl: false });
    bundle.actions.clickRow("a", 2, { shift: true, ctrl: false });

    vi.mocked(buildResultFromArrow).mockReturnValue(
      buildResultFromStringRows([["1"], ["2"]]),
    );
    await run(bundle, "a");

    const page = bundle.store.getState().pages["a"];
    expect(page?.resultIsRefresh).toBe(true);
    expect([...(page?.selection?.rows ?? [])]).toEqual([0, 1]);
  });
});

describe("an edit that compiles to the same SQL", () => {
  // Each edit here is `clearFilterCustom`, which re-runs at once; what it
  // compiles to is whatever `compileSavedQuery` is mocked to say.
  beforeEach(() => {
    vi.mocked(analyzeColumnSources).mockResolvedValue(undefined);
    vi.mocked(compileSavedQuery).mockReturnValue({
      sql: "select 1",
      columnAnnotations: [],
      queryAnnotation: null,
    });
    vi.mocked(buildResultFromArrow).mockReturnValue(
      buildResultFromStringRows([["1"], ["2"], ["3"]]),
    );
  });

  async function settled(bundle: AppStoreBundle) {
    await vi.waitFor(() =>
      expect(bundle.store.getState().pages["a"]?.running).toBe(false),
    );
  }

  async function tabWithRows(): Promise<AppStoreBundle> {
    const bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setSchemaJson("{}");
    bundle.actions.runQuery("a");
    await settled(bundle);
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    vi.mocked(runSql).mockClear();
    return bundle;
  }

  it("shows the rows on screen its new way, without fetching them", async () => {
    const bundle = await tabWithRows();
    const before = bundle.store.getState().pages["a"]?.result;

    vi.mocked(compileSavedQuery).mockReturnValue({
      sql: "select 1",
      columnAnnotations: [{ align: "right" }],
      queryAnnotation: null,
    });
    bundle.actions.clearFilterCustom("a");
    await settled(bundle);

    expect(runSql).not.toHaveBeenCalled();
    const page = bundle.store.getState().pages["a"];
    expect(page?.result).not.toBe(before);
    expect(page?.result?.visible[0]?.meta.text_align).toBe("right");
    expect(page?.result?.text(2, page.result.visible[0])).toBe("3");
    expect(page?.resultIsRefresh).toBe(true);
    expect([...(page?.selection?.rows ?? [])]).toEqual([1]);
  });

  it("leaves rows that would look the same as they are", async () => {
    const bundle = await tabWithRows();
    const before = bundle.store.getState().pages["a"]?.result;

    bundle.actions.clearFilterCustom("a");
    await settled(bundle);

    expect(runSql).not.toHaveBeenCalled();
    expect(bundle.store.getState().pages["a"]?.result).toBe(before);
  });

  it("isn't overtaken by an earlier run's rows landing after it", async () => {
    const bundle = await tabWithRows();
    let land: (table: never) => void = () => {};
    vi.mocked(runSql).mockReturnValueOnce(
      new Promise((resolve) => (land = resolve)),
    );
    vi.mocked(compileSavedQuery).mockReturnValueOnce({
      sql: "select 2",
      columnAnnotations: [],
      queryAnnotation: null,
    });
    bundle.actions.clearFilterCustom("a");
    await vi.waitFor(() => expect(runSql).toHaveBeenCalledTimes(1));

    // Back to the query on screen before the other one's rows arrive.
    vi.mocked(compileSavedQuery).mockReturnValue({
      sql: "select 1",
      columnAnnotations: [{ align: "right" }],
      queryAnnotation: null,
    });
    bundle.actions.clearFilterCustom("a");
    await vi.waitFor(() =>
      expect(
        bundle.store.getState().pages["a"]?.result?.visible[0]?.meta.text_align,
      ).toBe("right"),
    );
    const kept = bundle.store.getState().pages["a"]?.result;
    vi.mocked(buildResultFromArrow).mockReturnValueOnce(
      buildResultFromStringRows([["other"]]),
    );
    land({} as never);
    await new Promise((r) => setTimeout(r, 0));

    expect(bundle.store.getState().pages["a"]?.result).toBe(kept);
  });

  it("is still fetched again by the Refresh button", async () => {
    const bundle = await tabWithRows();

    bundle.actions.runQuery("a");
    await settled(bundle);

    expect(runSql).toHaveBeenCalledTimes(1);
  });
});

describe("the query tree", () => {
  let bundle: AppStoreBundle;
  const query = (id: string, position: number): Source => ({
    id,
    kind: "query",
    name: id,
    createdAt: 0,
    modifiedAt: 0,
    lastPlay: 0,
    definition: "{}",
    parent: null,
    position,
    queryId: `query-${id}`,
    playlistId: null,
  });
  beforeEach(() => {
    vi.mocked(sourceArrange).mockClear();
    vi.mocked(folderAdd).mockClear();
    vi.mocked(folderDelete).mockClear();
    vi.mocked(folderRename).mockClear();
    bundle = createAppStore(fakeEnv());
    bundle.store.setState((s) => {
      s.sources = { status: "ready", data: [query("a", 0), query("b", 1)] };
      s.folders = { status: "ready", data: [] };
    });
  });

  it("adds a new folder at the top, expanded, and starts renaming it", () => {
    bundle.actions.newFolder(null);
    const s = bundle.store.getState();
    const [folder] = s.folders.data;
    expect(folder.position).toBe(-1);
    expect(folder.parent).toBeNull();
    expect(s.renamingTreeItem).toEqual({ kind: "folder", id: folder.id });
    expect(s.expandedFolders.has(folder.id)).toBe(true);
    expect(vi.mocked(folderAdd)).toHaveBeenCalledWith(folder);

    bundle.actions.commitTreeRename(
      { kind: "folder", id: folder.id },
      "  Mixes ",
    );
    expect(bundle.store.getState().folders.data[0].name).toBe("Mixes");
    expect(bundle.store.getState().renamingTreeItem).toBeNull();
    expect(vi.mocked(folderRename)).toHaveBeenCalledWith({
      id: folder.id,
      name: "Mixes",
    });
  });

  it("moves an item, locally and in the backend", () => {
    bundle.actions.newFolder(null);
    const folder = bundle.store.getState().folders.data[0].id;
    bundle.actions.moveTreeItem(
      { kind: "source", id: "b" },
      { kind: "into", folder },
    );
    const b = bundle.store.getState().sources.data.find((q) => q.id === "b");
    expect(b).toMatchObject({ parent: folder, position: 0 });
    expect(vi.mocked(sourceArrange)).toHaveBeenCalledWith({
      placements: [{ kind: "source", id: "b", parent: folder, position: 0 }],
    });
  });

  it("deletes a folder along with its contents", async () => {
    bundle.actions.newFolder(null);
    const folder = bundle.store.getState().folders.data[0].id;
    bundle.actions.moveTreeItem(
      { kind: "source", id: "b" },
      { kind: "into", folder },
    );
    bundle.actions.deleteFolder(folder);
    const s = bundle.store.getState();
    expect(s.folders.data).toEqual([]);
    expect(s.sources.data.map((q) => q.id)).toEqual(["a"]);
    await vi.waitFor(() =>
      expect(vi.mocked(folderDelete)).toHaveBeenCalledWith({ id: folder }),
    );
  });

  it("expands an empty folder that something is dropped into", () => {
    bundle.actions.newFolder(null);
    const folder = bundle.store.getState().folders.data[0].id;
    bundle.actions.toggleFolderExpanded(folder); // collapse it
    expect(
      bundle.actions.moveTreeItem(
        { kind: "source", id: "a" },
        { kind: "into", folder },
      ),
    ).toBe(true);
    expect(bundle.store.getState().expandedFolders.has(folder)).toBe(true);

    // A drop that moves nothing says so.
    expect(
      bundle.actions.moveTreeItem(
        { kind: "source", id: "a" },
        { kind: "into", folder },
      ),
    ).toBe(false);
  });

  it("asks for a new query's name in its folder, then saves and opens it", () => {
    vi.mocked(queryAdd).mockClear();
    bundle.actions.newFolder(null);
    const folder = bundle.store.getState().folders.data[0].id;
    bundle.actions.moveTreeItem(
      { kind: "source", id: "a" },
      { kind: "into", folder },
    );
    bundle.actions.toggleFolderExpanded(folder); // collapse it
    const tabsBefore = bundle.store.getState().tabs.length;
    bundle.actions.addQuery(folder);
    // Nothing exists yet: the folder opens on a name field for it.
    let s = bundle.store.getState();
    expect(s.newTreeQuery).toEqual({ folder });
    expect(s.expandedFolders.has(folder)).toBe(true);
    expect(s.tabs).toHaveLength(tabsBefore);
    expect(vi.mocked(queryAdd)).not.toHaveBeenCalled();

    bundle.actions.commitNewTreeQuery("  Late Night  ");
    s = bundle.store.getState();
    expect(s.newTreeQuery).toBeNull();
    const id = s.activeTabId!;
    const added = s.sources.data[0];
    expect(added).toMatchObject({
      id,
      kind: "query",
      name: "Late Night",
      parent: folder,
      position: -1,
    });
    // The tab names the source; the query row it wraps has an id of its own.
    expect(added.queryId).toMatch(/^[0-9a-f-]{36}$/);
    expect(added.queryId).not.toBe(id);
    expect(vi.mocked(queryAdd)).toHaveBeenCalledWith(added);
    expect(selectQueryTab(s, id)).toMatchObject({
      name: "Late Night",
      persisted: true,
    });
    expect(selectIsUnsaved(s, id)).toBe(false);
  });

  it("adds no query for a blank name, or when abandoned", () => {
    vi.mocked(queryAdd).mockClear();
    const tabsBefore = bundle.store.getState().tabs.length;
    bundle.actions.addQuery(null);
    bundle.actions.commitNewTreeQuery("   ");
    expect(bundle.store.getState().newTreeQuery).toBeNull();
    bundle.actions.addQuery(null);
    bundle.actions.cancelNewTreeQuery();
    expect(bundle.store.getState().newTreeQuery).toBeNull();
    expect(bundle.store.getState().tabs).toHaveLength(tabsBefore);
    expect(vi.mocked(queryAdd)).not.toHaveBeenCalled();
  });

  it("saves a new tab's query unnamed at the top of its folder", () => {
    vi.mocked(queryAdd).mockClear();
    bundle.actions.newQueryTab();
    const id = bundle.store.getState().activeTabId!;
    expect(selectIsUnsaved(bundle.store.getState(), id)).toBe(true);
    bundle.actions.saveQuery(id);
    const added = bundle.store.getState().sources.data[0];
    expect(added).toMatchObject({ id, parent: null, position: -1 });
    expect(added.name).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  });

  it("puts a new query back to unsaved when the backend turns it down", async () => {
    vi.mocked(queryAdd).mockRejectedValueOnce(new Error("500 nope"));
    bundle.actions.newQueryTab();
    const id = bundle.store.getState().activeTabId!;
    bundle.actions.saveQuery(id);
    await vi.waitFor(() =>
      expect(selectQueryTab(bundle.store.getState(), id)).toMatchObject({
        name: "",
        persisted: false,
      }),
    );
    expect(bundle.store.getState().sources.data.map((q) => q.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("renames a query in place, and the tab that has it open", () => {
    openQueryTab(bundle, "a");
    bundle.actions.beginTreeRename({ kind: "source", id: "a" });
    bundle.actions.commitTreeRename({ kind: "source", id: "a" }, "Renamed");
    const s = bundle.store.getState();
    expect(s.sources.data.find((q) => q.id === "a")?.name).toBe("Renamed");
    expect(s.tabs.find((t) => t.id === "a")?.name).toBe("Renamed");
    expect(vi.mocked(sourceRename)).toHaveBeenCalledWith({
      id: "a",
      name: "Renamed",
    });
  });

  it("duplicates and deletes a query that isn't open", () => {
    bundle.actions.duplicateQuery("b");
    const s = bundle.store.getState();
    expect(s.tabs).toHaveLength(1);
    expect(s.tabs[0]).toMatchObject({ kind: "query", persisted: false });

    bundle.actions.requestDelete("b");
    expect(bundle.store.getState().pendingDelete).toEqual({
      id: "b",
      kind: "query",
      name: "b",
      unsaved: false,
    });
    bundle.actions.confirmDelete();
    expect(vi.mocked(queryDelete)).toHaveBeenCalledWith({ id: "b" });
    expect(bundle.store.getState().sources.data.map((q) => q.id)).toEqual([
      "a",
    ]);
  });

  it("remembers which folders are expanded", () => {
    const env = fakeEnv();
    const first = createAppStore(env);
    first.actions.toggleFolderExpanded("f");
    expect(first.store.getState().expandedFolders.has("f")).toBe(true);
    expect(createAppStore(env).store.getState().expandedFolders).toEqual(
      new Set(["f"]),
    );
  });

  it("collapses every folder at once, and remembers that", () => {
    const env = fakeEnv();
    const bundle = createAppStore(env);
    // A new folder opens expanded.
    bundle.actions.newFolder(null);
    bundle.actions.newFolder(null);
    expect(selectAnyFolderExpanded(bundle.store.getState())).toBe(true);
    bundle.actions.collapseAllFolders();
    expect(bundle.store.getState().expandedFolders.size).toBe(0);
    expect(selectAnyFolderExpanded(bundle.store.getState())).toBe(false);
    expect(createAppStore(env).store.getState().expandedFolders.size).toBe(0);
  });

  it("counts no folder as expanded that isn't there any more", () => {
    const bundle = createAppStore(fakeEnv());
    bundle.actions.toggleFolderExpanded("gone");
    expect(selectAnyFolderExpanded(bundle.store.getState())).toBe(false);
  });
});

describe("autosave", () => {
  const IDLE = 5000;
  let bundle: AppStoreBundle;

  /** The definitions written so far, as their filter text. */
  const written = () =>
    vi
      .mocked(sourceUpdateDefinition)
      .mock.calls.map(
        ([p]) =>
          (JSON.parse(p.definition) as { filter: { custom: string } }).filter
            .custom,
      );

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(sourceUpdateDefinition).mockReset();
    vi.mocked(sourceUpdateDefinition).mockResolvedValue(null);
    bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
  });
  afterEach(() => {
    bundle.dispose();
    vi.useRealTimers();
  });

  it("writes a saved query's edit once the app has been idle for a while", async () => {
    bundle.actions.setFilterCustom("a", "jazz");
    await vi.advanceTimersByTimeAsync(IDLE - 1);
    expect(sourceUpdateDefinition).not.toHaveBeenCalled();
    // No Save button, no ✱: the edit is on its way.
    expect(selectIsUnsaved(bundle.store.getState(), "a")).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(written()).toEqual(["jazz"]);
    expect(selectQueryTab(bundle.store.getState(), "a")?.saved.filter).toEqual({
      custom: "jazz",
      presets: [],
    });
  });

  it("writes only the last of a burst of edits", async () => {
    bundle.actions.setFilterCustom("a", "j");
    await vi.advanceTimersByTimeAsync(IDLE - 1000);
    bundle.actions.setFilterCustom("a", "ja");
    await vi.advanceTimersByTimeAsync(IDLE - 1000);
    bundle.actions.setFilterCustom("a", "jazz");
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(written()).toEqual(["jazz"]);
  });

  it("waits for requests to the backend to settle, then for quiet after them", async () => {
    bundle.actions.setFilterCustom("a", "jazz");
    let settle = () => {};
    bundle.actions.noteRequest(
      new Promise<void>((resolve) => {
        settle = resolve;
      }),
    );
    await vi.advanceTimersByTimeAsync(IDLE * 3);
    expect(sourceUpdateDefinition).not.toHaveBeenCalled();
    settle();
    await vi.advanceTimersByTimeAsync(IDLE - 1);
    expect(sourceUpdateDefinition).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(written()).toEqual(["jazz"]);
  });

  it("keeps an unsaved query's edits in its tab", async () => {
    bundle.actions.newQueryTab();
    const id = bundle.store.getState().activeTabId!;
    bundle.actions.setFilterCustom(id, "jazz");
    await vi.advanceTimersByTimeAsync(IDLE * 2);
    expect(sourceUpdateDefinition).not.toHaveBeenCalled();
  });

  it("shows Save after a failed write, and Save tries again at once", async () => {
    vi.mocked(sourceUpdateDefinition).mockRejectedValueOnce(new Error("500"));
    bundle.actions.setFilterCustom("a", "jazz");
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(selectIsUnsaved(bundle.store.getState(), "a")).toBe(true);
    expect(selectQueryTab(bundle.store.getState(), "a")?.saveFailed).toBe(true);

    bundle.actions.saveQuery("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(written()).toEqual(["jazz", "jazz"]);
    expect(selectIsUnsaved(bundle.store.getState(), "a")).toBe(false);
  });

  it("sends a closed tab's pending write at once", async () => {
    bundle.actions.setFilterCustom("a", "jazz");
    bundle.actions.closeTab("a");
    await vi.advanceTimersByTimeAsync(0);
    expect(written()).toEqual(["jazz"]);
  });

  it("drops a deleted query's pending write", async () => {
    bundle.actions.setFilterCustom("a", "jazz");
    bundle.actions.requestDelete("a");
    bundle.actions.confirmDelete();
    await vi.advanceTimersByTimeAsync(IDLE * 2);
    expect(sourceUpdateDefinition).not.toHaveBeenCalled();
  });

  it("saves a restored tab's edits the backend never acknowledged", async () => {
    const env = fakeEnv();
    const before = createAppStore(env);
    openQueryTab(before, "a");
    before.actions.setFilterCustom("a", "jazz");
    before.dispose(); // the page goes away before the write is sent
    expect(sourceUpdateDefinition).not.toHaveBeenCalled();

    const after = createAppStore(env);
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(written()).toEqual(["jazz"]);
    after.dispose();
  });
});

describe("a filter's strategy", () => {
  const IDLE = 5000;
  let bundle: AppStoreBundle;
  const filter = () =>
    selectQueryTab(bundle.store.getState(), "a")?.live.filter;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(sourceUpdateDefinition).mockReset();
    vi.mocked(sourceUpdateDefinition).mockResolvedValue(null);
    bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.ensureRun("a");
  });
  afterEach(() => {
    bundle.dispose();
    vi.useRealTimers();
  });

  it("keeps Querydown as written when switching to basic text", () => {
    bundle.actions.setFilterCustom("a", "year:>2000");
    bundle.actions.setFilterStrategy("a", "basic_text");
    expect(filter()).toMatchObject({
      custom: "year:>2000",
      strategy: "basic_text",
    });
  });

  it("turns basic text into the Querydown it stood for", () => {
    bundle.actions.setFilterStrategy("a", "basic_text");
    bundle.actions.setFilterCustom("a", `"it's cool"`);
    bundle.actions.setFilterStrategy("a", "querydown");
    expect(filter()).toEqual({
      custom: `^e"\\"it's" 'cool"'`,
      presets: [],
    });
  });

  it("is stored with the query, and undone like any edit", async () => {
    bundle.actions.setFilterStrategy("a", "basic_text");
    await vi.advanceTimersByTimeAsync(IDLE);
    const stored = JSON.parse(
      vi.mocked(sourceUpdateDefinition).mock.calls.at(-1)![0].definition,
    ) as { filter: unknown };
    expect(stored.filter).toEqual({
      custom: "",
      presets: [],
      strategy: "basic_text",
    });
    bundle.actions.undo("a");
    expect(filter()?.strategy).toBeUndefined();
  });
});

describe("undo and redo", () => {
  let bundle: AppStoreBundle;
  const filter = () =>
    selectQueryTab(bundle.store.getState(), "a")?.live.filter.custom;
  const can = () => ({
    undo: selectCanUndo(bundle.store.getState(), "a"),
    redo: selectCanRedo(bundle.store.getState(), "a"),
  });

  beforeEach(() => {
    vi.useFakeTimers();
    bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.ensureRun("a"); // the first checkpoint: the query as opened
  });
  afterEach(() => {
    bundle.dispose();
    vi.useRealTimers();
  });

  it("steps back and forth through the definitions the page has run", () => {
    expect(can()).toEqual({ undo: false, redo: false });
    bundle.actions.clearFilterCustom("a"); // runs, but changes nothing
    expect(can()).toEqual({ undo: false, redo: false });
    bundle.actions.toggleFilterPreset("a", "p1");
    bundle.actions.toggleFilterPreset("a", "p2");
    expect(can()).toEqual({ undo: true, redo: false });

    bundle.actions.undo("a");
    expect(
      selectQueryTab(bundle.store.getState(), "a")?.live.filter.presets,
    ).toEqual(["p1"]);
    expect(can()).toEqual({ undo: true, redo: true });
    bundle.actions.undo("a");
    expect(
      selectQueryTab(bundle.store.getState(), "a")?.live.filter.presets,
    ).toEqual([]);
    expect(can()).toEqual({ undo: false, redo: true });

    bundle.actions.redo("a");
    bundle.actions.redo("a");
    expect(
      selectQueryTab(bundle.store.getState(), "a")?.live.filter.presets,
    ).toEqual(["p1", "p2"]);
    expect(can()).toEqual({ undo: true, redo: false });
  });

  it("drops what was undone once something else runs", () => {
    bundle.actions.toggleFilterPreset("a", "p1");
    bundle.actions.undo("a");
    bundle.actions.toggleFilterPreset("a", "p2");
    expect(can()).toEqual({ undo: true, redo: false });
    bundle.actions.undo("a");
    expect(
      selectQueryTab(bundle.store.getState(), "a")?.live.filter.presets,
    ).toEqual([]);
  });

  it("undoes an edit still waiting on its run first, and can redo it", () => {
    bundle.actions.setFilterCustom("a", "jazz"); // debounced: not run yet
    expect(can()).toEqual({ undo: true, redo: false });
    bundle.actions.undo("a");
    expect(filter()).toBe("");
    expect(can()).toEqual({ undo: false, redo: true });
    bundle.actions.redo("a");
    expect(filter()).toBe("jazz");
  });

  it("checkpoints a debounced edit when its run fires", async () => {
    bundle.actions.setFilterCustom("a", "j");
    bundle.actions.setFilterCustom("a", "jazz");
    await vi.advanceTimersByTimeAsync(300);
    bundle.actions.undo("a");
    // One step: the keystrokes ran once, as one edit.
    expect(filter()).toBe("");
  });

  it("saves the definition it steps to, lazily", async () => {
    vi.mocked(sourceUpdateDefinition).mockReset();
    vi.mocked(sourceUpdateDefinition).mockResolvedValue(null);
    bundle.actions.toggleFilterPreset("a", "p1");
    bundle.actions.undo("a");
    expect(sourceUpdateDefinition).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000);
    expect(sourceUpdateDefinition).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(vi.mocked(sourceUpdateDefinition).mock.calls[0][0].definition),
    ).toMatchObject({ filter: { custom: "", presets: [] } });
  });
});

describe("undo steps with entry writes", () => {
  // Steps are written to query tab "a": the history doesn't care which kind of
  // page it belongs to, and `dml` (mocked at the top of the file) stands in for
  // the backend, so the writes themselves are fake.
  let bundle: AppStoreBundle;
  const page = () => bundle.store.getState().pages["a"];
  const filter = () =>
    selectQueryTab(bundle.store.getState(), "a")?.live.filter.custom;
  const can = () => ({
    undo: selectCanUndo(bundle.store.getState(), "a"),
    redo: selectCanRedo(bundle.store.getState(), "a"),
  });
  /** The operations of each `dml` request sent, as `operation:id`. */
  const sent = () =>
    vi
      .mocked(dml)
      .mock.calls.map(([req]) =>
        req.operations.map(
          (op) =>
            `${op.operation}:${op.operation === "insert" ? op.values.id : op.where.id}`,
        ),
      );
  /** Removing entry `id`, and its undo. */
  const removal = (id: string): EntryWrites => ({
    apply: [{ operation: "delete", table: "playlist_track", where: { id } }],
    revert: [
      {
        operation: "insert",
        table: "playlist_track",
        values: { id, playlist: "p", track: "t", position: 1 },
      },
    ],
  });
  const prepared = (writes: EntryWrites, edit?: PreparedStep["edit"]) => () =>
    Promise.resolve({ writes, edit });
  /** Waits for the page's writes and its run to settle. */
  const settled = () =>
    vi.waitFor(() => {
      expect(page()?.writing).toBe(false);
      expect(page()?.running).toBe(false);
    });

  beforeEach(async () => {
    vi.mocked(dml).mockReset();
    vi.mocked(dml).mockResolvedValue({});
    vi.mocked(analyzeColumnSources).mockResolvedValue(undefined);
    vi.mocked(compileSavedQuery).mockReturnValue({
      sql: "select 1",
      columnAnnotations: [],
      queryAnnotation: null,
    });
    vi.mocked(buildResultFromArrow).mockReturnValue(
      buildResultFromStringRows([["1"], ["2"]]),
    );
    bundle = createAppStore(fakeEnv());
    openQueryTab(bundle, "a");
    bundle.actions.setSchemaJson("{}");
    bundle.actions.ensureRun("a"); // the first checkpoint: the query as opened
    await settled();
  });
  afterEach(() => {
    bundle.dispose();
  });

  it("records a step once its writes land, and undoes and redoes it", async () => {
    await expect(
      bundle.actions.writeStep("a", prepared(removal("e1"))),
    ).resolves.toBe(true);
    expect(sent()).toEqual([["delete:e1"]]);
    expect(can()).toEqual({ undo: true, redo: false });

    bundle.actions.undo("a");
    await settled();
    expect(sent()).toEqual([["delete:e1"], ["insert:e1"]]);
    expect(can()).toEqual({ undo: false, redo: true });

    bundle.actions.redo("a");
    await settled();
    expect(sent()).toEqual([["delete:e1"], ["insert:e1"], ["delete:e1"]]);
    expect(can()).toEqual({ undo: true, redo: false });
  });

  it("reloads the results as new rows, though the SQL is the same", async () => {
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    await bundle.actions.writeStep("a", prepared(removal("e1")));
    await settled();
    expect(page()?.resultIsRefresh).toBe(false);
    expect(page()?.selection).toBeUndefined();
  });

  it("records nothing when its writes fail", async () => {
    vi.mocked(dml).mockRejectedValueOnce(new Error("constraint"));
    await expect(
      bundle.actions.writeStep("a", prepared(removal("e1"))),
    ).resolves.toBe(false);
    expect(page()?.undo.steps).toEqual([]);
    expect(can()).toEqual({ undo: false, redo: false });
  });

  it("leaves the history where it was when an undo's writes fail", async () => {
    await bundle.actions.writeStep("a", prepared(removal("e1")));
    vi.mocked(dml).mockRejectedValueOnce(new Error("constraint"));
    bundle.actions.undo("a");
    await settled();
    expect(page()?.undo.index).toBe(1);
    expect(can()).toEqual({ undo: true, redo: false });

    bundle.actions.undo("a"); // and it can be tried again
    await settled();
    expect(page()?.undo.index).toBe(0);
    expect(sent()).toEqual([["delete:e1"], ["insert:e1"], ["insert:e1"]]);
  });

  it("runs queued writes one at a time, in order, and holds undo for them", async () => {
    let land!: () => void;
    vi.mocked(dml).mockImplementationOnce(
      () => new Promise((resolve) => (land = () => resolve({}))),
    );
    const first = bundle.actions.writeStep("a", prepared(removal("e1")));
    const second = bundle.actions.writeStep("a", prepared(removal("e2")));
    await vi.waitFor(() => expect(sent()).toEqual([["delete:e1"]]));
    expect(page()?.writing).toBe(true);
    bundle.actions.undo("a"); // waits on the writes: does nothing
    expect(sent()).toEqual([["delete:e1"]]);

    land();
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(sent()).toEqual([["delete:e1"], ["delete:e2"]]);
    await settled();

    bundle.actions.undo("a");
    await settled();
    bundle.actions.undo("a");
    await settled();
    expect(sent().slice(2)).toEqual([["insert:e2"], ["insert:e1"]]);
    expect(can()).toEqual({ undo: false, redo: true });
  });

  it("applies a step's edit with its writes, and undoes them together", async () => {
    bundle.actions.setFilterCustom("a", "jazz"); // debounced: not run yet
    await bundle.actions.writeStep(
      "a",
      prepared(removal("e1"), (def) => {
        def.filter.custom = "";
      }),
    );
    await settled();
    expect(filter()).toBe("");
    // The edit made before the step is a step of its own.
    expect(
      page()?.undo.steps.map((s) => s.definition?.after.filter.custom),
    ).toEqual(["jazz", ""]);

    bundle.actions.undo("a");
    await settled();
    expect(filter()).toBe("jazz");
    expect(sent()).toEqual([["delete:e1"], ["insert:e1"]]);

    bundle.actions.undo("a"); // the edit alone: no writes
    expect(filter()).toBe("");
    expect(sent()).toHaveLength(2);
  });
});

describe("playlist tabs", () => {
  const SOURCE = "00000000-0000-0000-0000-0000000000c1";
  const PLAYLIST = "00000000-0000-0000-0000-0000000000d1";
  const ENTRY = "00000000-0000-0000-0000-0000000000b1";
  let bundle: AppStoreBundle;

  function openPlaylistTab(definition = "{}") {
    bundle.actions.openTab({
      id: SOURCE,
      name: "Road trip",
      definition,
      kind: "playlist",
      playlistId: PLAYLIST,
    });
  }

  /** Runs `tabId`'s page and waits for its rows to land. */
  async function run(tabId: string) {
    bundle.actions.runQuery(tabId);
    await vi.waitFor(() =>
      expect(bundle.store.getState().pages[tabId]?.running).toBe(false),
    );
  }

  beforeEach(() => {
    vi.mocked(compileSavedQuery).mockClear();
    vi.mocked(compilePlaylist).mockClear();
    vi.mocked(analyzeColumnSources).mockResolvedValue(undefined);
    vi.mocked(buildResultFromArrow).mockReturnValue(
      buildResultFromStringRows([[ENTRY, "1", "t1"]]),
    );
    bundle = createAppStore(fakeEnv());
    bundle.actions.setSchemaJson("{}");
  });
  afterEach(() => bundle.dispose());

  it("opens a playlist source in a playlist tab, with no unsaved state", () => {
    openPlaylistTab(
      JSON.stringify({
        filter: { custom: "jazz", presets: [] },
        sort: { builtin: { preset: "playlist_order" } },
        display: { custom: "$title" },
      }),
    );
    const t = selectPageTab(bundle.store.getState(), SOURCE);
    expect(t).toMatchObject({
      kind: "playlist",
      playlistId: PLAYLIST,
      name: "Road trip",
    });
    expect(t?.live.filter.custom).toBe("jazz");
    expect(selectQueryTab(bundle.store.getState(), SOURCE)).toBeUndefined();
    expect(selectIsUnsaved(bundle.store.getState(), SOURCE)).toBe(false);
  });

  it("compiles each tab as its kind calls for", async () => {
    openPlaylistTab();
    openQueryTab(bundle, "q");
    await run(SOURCE);
    await run("q");
    expect(compilePlaylist).toHaveBeenCalledTimes(1);
    expect(vi.mocked(compilePlaylist).mock.calls[0][0]).toBe(PLAYLIST);
    expect(compileSavedQuery).toHaveBeenCalledTimes(1);
  });

  it("edits only the current schema's records: a playlist's entries are in `app`", async () => {
    vi.mocked(analyzeColumnSources).mockResolvedValue([]);
    bundle.actions.setSchemaJson(
      JSON.stringify({
        tables: [
          { name: "track", columns: [], unique_constraints: [["id"]] },
          {
            name: "playlist_track",
            schema: ["app"],
            columns: [],
            unique_constraints: [["id"]],
          },
        ],
        links: [],
      }),
    );
    openPlaylistTab();
    await run(SOURCE);
    await vi.waitFor(() => expect(recordKeyColumns).toHaveBeenCalled());
    const tables = vi.mocked(recordKeyColumns).mock.lastCall?.[1];
    expect(tables?.map((t) => t.name)).toEqual(["track"]);
  });

  it("re-reads a row by the entry it lists", () => {
    openPlaylistTab();
    bundle.actions.setResults(
      SOURCE,
      buildResultFromStringRows([[ENTRY, "1", "t1"]]),
      {
        records: [{ table: "track", keyColumns: ["id"], keyIndices: [2] }],
      },
    );
    expect(selectRowContext(bundle.store.getState(), SOURCE, 0)).toMatchObject({
      kind: "playlist",
      playlistId: PLAYLIST,
      entryId: ENTRY,
    });
  });

  it("saves its definition through the source, and undoes an edit", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(sourceUpdateDefinition).mockReset();
      vi.mocked(sourceUpdateDefinition).mockResolvedValue(null);
      openPlaylistTab();
      await vi.advanceTimersByTimeAsync(0);
      bundle.actions.runQuery(SOURCE);
      bundle.actions.setFilterCustom(SOURCE, "jazz");
      bundle.actions.runQuery(SOURCE);
      await vi.advanceTimersByTimeAsync(5000);
      const [params] = vi.mocked(sourceUpdateDefinition).mock.calls[0];
      expect(params.id).toBe(SOURCE);
      // A playlist's definition has no base and no full mode.
      expect(JSON.parse(params.definition)).toEqual({
        filter: { custom: "jazz", presets: [] },
        sort: { builtin: { preset: "playlist_order" } },
        display: { custom: "" },
      });

      expect(selectCanUndo(bundle.store.getState(), SOURCE)).toBe(true);
      bundle.actions.undo(SOURCE);
      expect(
        selectPageTab(bundle.store.getState(), SOURCE)?.live.filter.custom,
      ).toBe("");
      expect(selectCanRedo(bundle.store.getState(), SOURCE)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renames, as a saved query does", () => {
    openPlaylistTab();
    bundle.actions.beginRename(SOURCE);
    bundle.actions.setRenameBuffer("Long drive");
    bundle.actions.commitRename();
    expect(selectPageTab(bundle.store.getState(), SOURCE)?.name).toBe(
      "Long drive",
    );
    expect(vi.mocked(sourceRename)).toHaveBeenCalledWith({
      id: SOURCE,
      name: "Long drive",
    });
  });
});

describe("creating and managing playlists", () => {
  const FOLDER = "00000000-0000-0000-0000-0000000000f1";
  const PLAYLIST = "00000000-0000-0000-0000-0000000000d1";
  let bundle: AppStoreBundle;

  const source = (over: Partial<Source>): Source => ({
    id: "q",
    kind: "query",
    name: "q",
    createdAt: 0,
    modifiedAt: 0,
    lastPlay: 0,
    definition: "{}",
    parent: null,
    position: 0,
    queryId: "query-q",
    playlistId: null,
    ...over,
  });
  /** A playlist "Road trip" in `FOLDER`, beside query "q" there. */
  const roadTrip = source({
    id: "p",
    kind: "playlist",
    name: "Road trip",
    definition: JSON.stringify({
      filter: { custom: "jazz", presets: [] },
      sort: { builtin: { preset: "playlist_order" } },
      display: { custom: "$title" },
    }),
    parent: FOLDER,
    position: 3,
    queryId: null,
    playlistId: PLAYLIST,
  });

  /** The operations of each `dml` request sent, as `operation:table`. */
  const sent = () =>
    vi
      .mocked(dml)
      .mock.calls.map(([req]) =>
        req.operations.map((op) => `${op.operation}:${op.table}`),
      );
  /** The values of the `table` inserts in `dml` request `n`. */
  const inserted = (n: number, table: string) =>
    vi
      .mocked(dml)
      .mock.calls[n][0].operations.flatMap((op) =>
        op.operation === "insert" && op.table === table ? [op.values] : [],
      );
  /** Waits for `dml` to have been sent `n` times, and its effects to land. */
  const sentTimes = (n: number) =>
    vi.waitFor(() => expect(vi.mocked(dml)).toHaveBeenCalledTimes(n));

  beforeEach(() => {
    vi.mocked(dml).mockReset();
    vi.mocked(dml).mockResolvedValue({});
    vi.mocked(fetchPlaylistEntries).mockReset();
    vi.mocked(fetchPlaylistEntries).mockResolvedValue([]);
    bundle = createAppStore(fakeEnv());
    bundle.store.setState((s) => {
      s.sources = {
        status: "ready",
        data: [source({ parent: FOLDER, position: 2 }), roadTrip],
      };
      s.folders = {
        status: "ready",
        data: [{ id: FOLDER, name: "Mixes", parent: null, position: 0 }],
      };
    });
  });
  afterEach(() => bundle.dispose());

  it("adds an empty playlist at the top of its folder, and names it there once saved", async () => {
    bundle.actions.addPlaylist(FOLDER);
    // Nothing is listed before the backend has it.
    expect(bundle.store.getState().sources.data).toHaveLength(2);
    await vi.waitFor(() =>
      expect(bundle.store.getState().sources.data).toHaveLength(3),
    );
    expect(sent()).toEqual([["insert:playlist", "insert:source"]]);
    const s = bundle.store.getState();
    const added = s.sources.data[0];
    expect(added).toMatchObject({
      kind: "playlist",
      parent: FOLDER,
      position: 1,
      queryId: null,
    });
    expect(added.name).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d$/);
    const [playlistRow] = inserted(0, "playlist");
    const [sourceRow] = inserted(0, "source");
    expect(playlistRow).toEqual({
      id: added.playlistId,
      definition: added.definition,
    });
    expect(sourceRow).toMatchObject({
      id: added.id,
      name: added.name,
      source_folder: FOLDER,
      position: 1,
      playlist: added.playlistId,
    });
    // No filter, "Playlist order", and (with no presets loaded) an empty
    // display.
    expect(JSON.parse(added.definition)).toEqual({
      filter: { custom: "", presets: [] },
      sort: { builtin: { preset: "playlist_order" } },
      display: { custom: "" },
    });
    // Not opened: it's empty. Its name is up for editing in the explorer.
    expect(s.tabs).toHaveLength(0);
    expect(s.renamingTreeItem).toEqual({ kind: "source", id: added.id });
    expect(s.expandedFolders.has(FOLDER)).toBe(true);
  });

  it("adds nothing when the backend turns a new playlist down", async () => {
    vi.mocked(dml).mockRejectedValueOnce(new Error("500 nope"));
    bundle.actions.addPlaylist(null);
    await sentTimes(1);
    await Promise.resolve();
    const s = bundle.store.getState();
    expect(s.tabs).toHaveLength(0);
    expect(s.sources.data.map((x) => x.id)).toEqual(["q", "p"]);
  });

  it("duplicates a playlist with its entries, at the top of its folder", async () => {
    vi.mocked(fetchPlaylistEntries).mockResolvedValue([
      { id: "e1", track: "t1", position: 1 },
      { id: "e2", track: "t1", position: 2.5 },
    ]);
    bundle.actions.duplicatePlaylist("p");
    await vi.waitFor(() =>
      expect(bundle.store.getState().tabs).toHaveLength(1),
    );
    expect(fetchPlaylistEntries).toHaveBeenCalledWith(PLAYLIST);
    expect(sent()).toEqual([
      [
        "insert:playlist",
        "insert:source",
        "insert:playlist_track",
        "insert:playlist_track",
      ],
    ]);
    const copy = bundle.store.getState().sources.data[0];
    expect(copy).toMatchObject({
      kind: "playlist",
      name: "Road trip",
      parent: FOLDER,
      position: 1,
    });
    expect(copy.id).not.toBe("p");
    expect(copy.playlistId).not.toBe(PLAYLIST);
    expect(JSON.parse(copy.definition)).toEqual(
      JSON.parse(roadTrip.definition),
    );
    // Same tracks and positions, under new ids.
    const entries = inserted(0, "playlist_track");
    expect(entries.map((e) => [e.playlist, e.track, e.position])).toEqual([
      [copy.playlistId, "t1", 1],
      [copy.playlistId, "t1", 2.5],
    ]);
    expect(entries.map((e) => e.id)).not.toContain("e1");
    expect(bundle.store.getState().activeTabId).toBe(copy.id);
  });

  it("duplicates an open playlist's working definition", async () => {
    bundle.actions.openTab(roadTrip);
    bundle.actions.setFilterCustom("p", "blues");
    bundle.actions.duplicatePlaylist("p");
    await vi.waitFor(() =>
      expect(bundle.store.getState().tabs).toHaveLength(2),
    );
    const copy = bundle.store.getState().sources.data[0];
    expect(JSON.parse(copy.definition).filter.custom).toBe("blues");
  });

  it("deletes a playlist's entries, source and record, and closes its tab", async () => {
    vi.mocked(fetchPlaylistEntries).mockResolvedValue([
      { id: "e1", track: "t1", position: 1 },
      { id: "e2", track: "t2", position: 2 },
    ]);
    bundle.actions.openTab(roadTrip);
    bundle.actions.requestDelete("p");
    expect(bundle.store.getState().pendingDelete).toEqual({
      id: "p",
      kind: "playlist",
      name: "Road trip",
      unsaved: false,
    });
    bundle.actions.confirmDelete();
    const s = bundle.store.getState();
    expect(s.tabs).toHaveLength(0);
    expect(s.sources.data.map((x) => x.id)).toEqual(["q"]);
    await sentTimes(1);
    expect(vi.mocked(dml).mock.calls[0][0].operations).toMatchObject([
      { operation: "delete", table: "playlist_track", where: { id: "e1" } },
      { operation: "delete", table: "playlist_track", where: { id: "e2" } },
      { operation: "delete", table: "source", where: { id: "p" } },
      { operation: "delete", table: "playlist", where: { id: PLAYLIST } },
    ]);
    expect(vi.mocked(queryDelete)).not.toHaveBeenCalledWith({ id: "p" });
  });

  describe("converting a query", () => {
    const TRACKS = { records: [], trackIdColumn: 0 };

    /** Opens query "q" (a query of tracks) with rows of these track ids. */
    function openQuery(rows: string[][], base = "track") {
      bundle.actions.openTab(
        source({
          parent: FOLDER,
          definition: JSON.stringify({
            base,
            filter: { custom: "", presets: [] },
            sort: { custom: "" },
            display: { custom: "$title" },
          }),
        }),
      );
      bundle.actions.setResults("q", buildResultFromStringRows(rows), TRACKS);
    }

    it("saves the rows' tracks in the order shown, beside the query's tab", async () => {
      bundle.actions.openTab(roadTrip);
      bundle.actions.selectTab("p");
      openQuery([["t2"], [""], ["t1"], ["t2"]]);
      // The playlist's tab, then the query's — the new one goes between them
      // and the end.
      bundle.actions.reorderTab("q", 0);
      expect(selectCanConvertToPlaylist(bundle.store.getState(), "q")).toBe(
        true,
      );
      bundle.actions.convertToPlaylist("q");
      await vi.waitFor(() =>
        expect(bundle.store.getState().tabs).toHaveLength(3),
      );
      const s = bundle.store.getState();
      const added = s.sources.data[0];
      expect(added).toMatchObject({
        kind: "playlist",
        name: "q",
        parent: FOLDER,
        position: 1,
      });
      expect(s.tabs.map((t) => t.id)).toEqual(["q", added.id, "p"]);
      expect(s.activeTabId).toBe(added.id);
      // A row without a track is left out; a repeated track is listed twice.
      expect(
        inserted(0, "playlist_track").map((e) => [e.track, e.position]),
      ).toEqual([
        ["t2", 1],
        ["t1", 2],
        ["t2", 3],
      ]);
      // No filter and "Playlist order"; the display is the query's.
      expect(JSON.parse(added.definition)).toEqual({
        filter: { custom: "", presets: [] },
        sort: { builtin: { preset: "playlist_order" } },
        display: { custom: "$title" },
      });
      // The query is left as it was.
      expect(s.sources.data.find((x) => x.id === "q")).toBeDefined();
      expect(selectQueryTab(s, "q")?.live.base).toBe("track");
    });

    it("names an unsaved query's playlist for the moment, at the top level", async () => {
      bundle.actions.newQueryTab();
      const id = bundle.store.getState().activeTabId!;
      bundle.actions.setResults(
        id,
        buildResultFromStringRows([["t1"]]),
        TRACKS,
      );
      bundle.actions.convertToPlaylist(id);
      await vi.waitFor(() =>
        expect(bundle.store.getState().tabs).toHaveLength(2),
      );
      const added = bundle.store.getState().sources.data[0];
      expect(added.name).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d$/);
      expect(added.parent).toBeNull();
    });

    it("isn't available unless the rows on screen are the query's tracks", async () => {
      const can = (id: string) =>
        selectCanConvertToPlaylist(bundle.store.getState(), id);
      openQuery([["t1"]]);
      expect(can("q")).toBe(true);

      // Rows that aren't tracks.
      bundle.actions.setResults("q", buildResultFromStringRows([["x"]]), {
        records: [],
      });
      expect(can("q")).toBe(false);

      // A run in flight, then a failed one.
      bundle.actions.setSchemaJson("{}");
      bundle.actions.setResults(
        "q",
        buildResultFromStringRows([["t1"]]),
        TRACKS,
      );
      vi.mocked(compileSavedQuery).mockImplementationOnce(() => {
        throw new Error("Invalid querydown code");
      });
      bundle.actions.runQuery("q");
      expect(can("q")).toBe(false);
      await vi.waitFor(() =>
        expect(bundle.store.getState().pages["q"]?.running).toBe(false),
      );
      expect(bundle.store.getState().pages["q"]?.runFailed).toBe(true);
      expect(can("q")).toBe(false);
      bundle.actions.convertToPlaylist("q");
      expect(vi.mocked(dml)).not.toHaveBeenCalled();

      // A playlist page is never converted.
      bundle.actions.openTab(roadTrip);
      bundle.actions.setResults(
        "p",
        buildResultFromStringRows([["t1"]]),
        TRACKS,
      );
      expect(can("p")).toBe(false);
    });

    describe("with a track playing from the query", () => {
      const ROWS = [["t2"], [""], ["t1"], ["t2"]];
      const playing = (sourceTabId: string, id: string, rowIndex: number) =>
        bundle.actions.seedNowPlaying(
          { sourceTabId, id, rowIndex, title: null, artists: [], cover: null },
          { ...IDLE_PLAYBACK, playing: true, hasNext: true },
        );
      /** Converts "q" and runs the new playlist's page, whose rows are the
       * converted tracks; resolves to its id. */
      async function convertAndRun(): Promise<string> {
        bundle.actions.convertToPlaylist("q");
        await vi.waitFor(() =>
          expect(bundle.store.getState().tabs).toHaveLength(2),
        );
        const added = bundle.store.getState().sources.data[0].id;
        // The entry column, then the track.
        vi.mocked(buildResultFromArrow).mockReturnValue(
          buildResultFromStringRows([
            ["e1", "t2"],
            ["e2", "t1"],
            ["e3", "t2"],
          ]),
        );
        // `trackIdColumn` passes this through: column 1.
        vi.mocked(analyzeColumnSources).mockResolvedValue(1 as never);
        bundle.actions.runQuery(added);
        return added;
      }

      beforeEach(() => bundle.actions.setSchemaJson("{}"));
      afterEach(() => {
        vi.mocked(analyzeColumnSources).mockReset();
        vi.mocked(buildResultFromArrow).mockReset();
        vi.mocked(buildResultFromArrow).mockReturnValue(
          buildResultFromStringRows([["r"]]),
        );
      });

      it("plays on from the playlist, at its own entry", async () => {
        openQuery(ROWS);
        // The second t2: past a trackless row, and not t2's first entry.
        playing("q", "t2", 3);
        const added = await convertAndRun();
        // Handed over at once; found once the playlist's rows are in.
        expect(bundle.store.getState().currentTrack?.sourceTabId).toBe(added);
        await vi.waitFor(() =>
          expect(bundle.store.getState().currentTrack?.rowIndex).toBe(2),
        );
      });

      it("finds it by track when the query's rows have changed since", async () => {
        openQuery(ROWS);
        bundle.actions.convertToPlaylist("q");
        // Re-run before the playlist lands: row 0 is a new set's.
        bundle.actions.setResults(
          "q",
          buildResultFromStringRows([["t9"], ["t2"]]),
          TRACKS,
        );
        playing("q", "t2", 1);
        await vi.waitFor(() =>
          expect(bundle.store.getState().tabs).toHaveLength(2),
        );
        const added = bundle.store.getState().sources.data[0].id;
        expect(bundle.store.getState().currentTrack).toMatchObject({
          sourceTabId: added,
          rowIndex: null,
        });
      });

      it("stays with a track the playlist doesn't hold, or another tab's", async () => {
        openQuery(ROWS);
        playing("q", "t7", 0);
        await convertAndRun();
        await vi.waitFor(() =>
          expect(bundle.store.getState().sources.data).toHaveLength(3),
        );
        expect(bundle.store.getState().currentTrack?.sourceTabId).toBe("q");

        playing("p", "t1", 0);
        await convertAndRun();
        await vi.waitFor(() =>
          expect(bundle.store.getState().sources.data).toHaveLength(4),
        );
        expect(bundle.store.getState().currentTrack?.sourceTabId).toBe("p");
      });
    });
  });
});

describe("removing tracks and committing conditions", () => {
  const SOURCE = "00000000-0000-0000-0000-0000000000c1";
  const PLAYLIST = "00000000-0000-0000-0000-0000000000d1";
  let bundle: AppStoreBundle;

  /** The playlist's entries as stored: e1…e4, holding tracks t1…t4 (t2 twice,
   * in e2 and e4), at positions 1…4. */
  const ENTRIES = [
    { id: "e1", track: "t1", position: 1 },
    { id: "e2", track: "t2", position: 2 },
    { id: "e3", track: "t3", position: 3 },
    { id: "e4", track: "t2", position: 4 },
  ];
  /** The rows the page shows: its entries' `$id` and `$position` columns, then
   * the track. */
  let pageRows: string[][];
  /** The rows a commit's read gets back: the entries in sorted order. */
  let sortedRows: string[][];

  const page = () => bundle.store.getState().pages[SOURCE];
  const live = () => selectPageTab(bundle.store.getState(), SOURCE)?.live;
  /** Each `dml` request's operations, as `operation:id` (and `=position` for
   * an update). */
  const sent = () =>
    vi
      .mocked(dml)
      .mock.calls.map(([req]) =>
        req.operations.map((op) =>
          op.operation === "insert"
            ? `insert:${String(op.values.id)}@${String(op.values.position)}`
            : op.operation === "update"
              ? `update:${op.where.id}=${String(op.values.position)}`
              : `delete:${op.where.id}`,
        ),
      );
  /** Waits for the page's writes and its run to settle. */
  const settled = () =>
    vi.waitFor(() => {
      expect(page()?.writing).toBe(false);
      expect(page()?.running).toBe(false);
    });

  /** Opens the playlist on `def` and runs it, with `rows` on screen. */
  async function open(def: object, rows: string[][]) {
    pageRows = rows;
    bundle.actions.openTab({
      id: SOURCE,
      name: "Road trip",
      definition: JSON.stringify(def),
      kind: "playlist",
      playlistId: PLAYLIST,
    });
    bundle.actions.ensureRun(SOURCE);
    await settled();
  }

  const PLAIN = {
    filter: { custom: "", presets: [] },
    sort: { builtin: { preset: "playlist_order" } },
    display: { custom: "$title" },
  };
  const FILTERED = { ...PLAIN, filter: { custom: "jazz", presets: [] } };
  const SORTED = { ...FILTERED, sort: { custom: "\\\\title" } };

  beforeEach(() => {
    vi.mocked(dml).mockReset();
    vi.mocked(dml).mockResolvedValue({});
    vi.mocked(fetchPlaylistEntries).mockReset();
    vi.mocked(fetchPlaylistEntries).mockResolvedValue(ENTRIES);
    vi.mocked(analyzeColumnSources).mockResolvedValue(undefined);
    // The page's run and a commit's read are told apart by their SQL, which
    // `runSql` hands on as the "table" the result is built from.
    vi.mocked(compilePlaylist).mockReset();
    vi.mocked(compilePlaylist).mockImplementation(
      (_id, _def, _presets, _schema, _prelude, options) => ({
        sql: options?.withFilter === false ? "sorted" : "page",
        columnAnnotations: [],
        queryAnnotation: null,
      }),
    );
    vi.mocked(runSql).mockImplementation((sql) =>
      Promise.resolve({ sql } as never),
    );
    vi.mocked(buildResultFromArrow).mockImplementation((table) =>
      buildResultFromStringRows(
        (table as unknown as { sql: string }).sql === "sorted"
          ? sortedRows
          : pageRows,
      ),
    );
    bundle = createAppStore(fakeEnv());
    bundle.actions.setSchemaJson("{}");
  });
  afterEach(() => {
    bundle.dispose();
    vi.mocked(runSql).mockReset();
    vi.mocked(runSql).mockResolvedValue({} as never);
    vi.mocked(buildResultFromArrow).mockReset();
    vi.mocked(buildResultFromArrow).mockReturnValue(
      buildResultFromStringRows([["r"]]),
    );
  });

  describe("removing rows", () => {
    const ALL_ROWS = ENTRIES.map((e) => [e.id, String(e.position), e.track]);

    it("deletes the rows' entries in one request, and undoes it", async () => {
      await open(PLAIN, ALL_ROWS);
      bundle.actions.clickRow(SOURCE, 1, { shift: false, ctrl: false });
      bundle.actions.clickRow(SOURCE, 3, { shift: false, ctrl: true });
      // The reload shows what's left.
      pageRows = ALL_ROWS.filter(([id]) => id !== "e2" && id !== "e4");
      bundle.actions.removeRows(SOURCE, [1, 3]);
      await settled();
      expect(sent()).toEqual([["delete:e2", "delete:e4"]]);
      // Nothing followed e4, so the row before it that stays (e3) is
      // selected, where it is now.
      expect(page()?.selection?.rows).toEqual(new Set([1]));

      bundle.actions.undo(SOURCE);
      await settled();
      // Re-inserted whole, with their ids and positions.
      expect(sent()[1]).toEqual(["insert:e2@2", "insert:e4@4"]);
      expect(inserted(1)).toEqual([
        { id: "e2", playlist: PLAYLIST, track: "t2", position: 2 },
        { id: "e4", playlist: PLAYLIST, track: "t2", position: 4 },
      ]);
    });

    it("selects the row after the last one removed, keeping the place", async () => {
      await open(PLAIN, ALL_ROWS);
      bundle.actions.setResultsScroll(SOURCE, 40);
      // Selected bottom-up: it's the last row shown that counts, not the last
      // clicked.
      bundle.actions.clickRow(SOURCE, 1, { shift: false, ctrl: false });
      bundle.actions.clickRow(SOURCE, 0, { shift: false, ctrl: true });
      pageRows = ALL_ROWS.slice(2);
      bundle.actions.removeRows(SOURCE, [1, 0]);
      await settled();
      expect(sent()).toEqual([["delete:e1", "delete:e2"]]);
      // e3, now the first row.
      expect(page()?.selection?.rows).toEqual(new Set([0]));
      expect(page()?.scrollOffset).toBe(40);
    });

    it("selects nothing when nothing is left", async () => {
      await open(PLAIN, ALL_ROWS);
      bundle.actions.clickRow(SOURCE, 0, { shift: false, ctrl: false });
      bundle.actions.clickRow(SOURCE, 3, { shift: true, ctrl: false });
      pageRows = [];
      bundle.actions.removeRows(SOURCE, [0, 1, 2, 3]);
      await settled();
      expect(page()?.selection).toBeUndefined();
    });

    it("selects nothing new when the write fails", async () => {
      await open(PLAIN, ALL_ROWS);
      vi.mocked(dml).mockRejectedValueOnce(new Error("500 nope"));
      bundle.actions.removeRows(SOURCE, [1]);
      await settled();
      // A later run is an ordinary one, and selects nothing.
      bundle.actions.runQuery(SOURCE);
      await settled();
      expect(page()?.selection).toBeUndefined();
    });

    it("skips entries that are already gone", async () => {
      await open(PLAIN, ALL_ROWS);
      vi.mocked(fetchPlaylistEntries).mockResolvedValue(
        ENTRIES.filter((e) => e.id !== "e2"),
      );
      bundle.actions.removeRows(SOURCE, [0, 1]);
      await settled();
      expect(sent()).toEqual([["delete:e1"]]);

      bundle.actions.removeRows(SOURCE, [1]); // e2 alone: nothing to do
      await settled();
      expect(sent()).toHaveLength(1);
      expect(page()?.undo.steps).toHaveLength(1);
    });

    it("does nothing on a query's page", async () => {
      openQueryTab(bundle, "q");
      bundle.actions.setResults("q", buildResultFromStringRows(ALL_ROWS));
      bundle.actions.removeRows("q", [0]);
      await Promise.resolve();
      expect(fetchPlaylistEntries).not.toHaveBeenCalled();
      expect(dml).not.toHaveBeenCalled();
    });
  });

  /** The values of the inserts in `dml` request `n`. */
  const inserted = (n: number) =>
    vi
      .mocked(dml)
      .mock.calls[n][0].operations.flatMap((op) =>
        op.operation === "insert" ? [op.values] : [],
      );

  describe("the filter's buttons", () => {
    /** "jazz" matches e1 and e3. */
    const MATCHED = [
      ["e1", "1", "t1"],
      ["e3", "3", "t3"],
    ];

    it("removes every matching entry, then clears the filter, as one step", async () => {
      await open(FILTERED, MATCHED);
      bundle.actions.removeMatching(SOURCE);
      await settled();
      expect(sent()).toEqual([["delete:e1", "delete:e3"]]);
      expect(live()?.filter).toEqual({ custom: "", presets: [] });

      bundle.actions.undo(SOURCE);
      await settled();
      expect(sent()[1]).toEqual(["insert:e1@1", "insert:e3@3"]);
      expect(live()?.filter.custom).toBe("jazz");
    });

    it("keeps only the matching entries", async () => {
      await open(FILTERED, MATCHED);
      bundle.actions.keepMatching(SOURCE);
      await settled();
      expect(sent()).toEqual([["delete:e2", "delete:e4"]]);
      expect(live()?.filter.custom).toBe("");
    });

    it("clears the filter without a request when there's nothing to remove", async () => {
      await open(
        FILTERED,
        ENTRIES.map((e) => [e.id, String(e.position), e.track]),
      );
      bundle.actions.keepMatching(SOURCE);
      await vi.waitFor(() => expect(live()?.filter.custom).toBe(""));
      await settled();
      expect(dml).not.toHaveBeenCalled();
      bundle.actions.undo(SOURCE);
      expect(live()?.filter.custom).toBe("jazz");
    });

    /** Neither button wrote, or even read the entries. */
    const stoodDown = async () => {
      bundle.actions.removeMatching(SOURCE);
      bundle.actions.keepMatching(SOURCE);
      await Promise.resolve();
      expect(fetchPlaylistEntries).not.toHaveBeenCalled();
      expect(dml).not.toHaveBeenCalled();
    };

    it("stand down when no filter applies", async () => {
      await open(PLAIN, MATCHED);
      await stoodDown();
    });

    it("stand down after a failed run", async () => {
      await open(FILTERED, MATCHED);
      bundle.store.setState((s) => {
        s.pages[SOURCE]!.runFailed = true;
      });
      await stoodDown();
    });

    it("stand down while a run is going", async () => {
      await open(FILTERED, MATCHED);
      bundle.actions.runQuery(SOURCE);
      expect(page()?.running).toBe(true);
      await stoodDown();
      await settled();
    });

    it("stand down while an edit waits on its run", async () => {
      await open(FILTERED, MATCHED);
      bundle.actions.setFilterCustom(SOURCE, "jazz fusion"); // debounced
      await stoodDown();
      await vi.waitFor(() =>
        expect(selectCanWriteFromRows(bundle.store.getState(), SOURCE)).toBe(
          true,
        ),
      );
    });

    it("don't remove what matched nothing", async () => {
      await open(FILTERED, []);
      bundle.actions.removeMatching(SOURCE);
      await Promise.resolve();
      expect(fetchPlaylistEntries).not.toHaveBeenCalled();
      // Keeping only nothing is still something.
      bundle.actions.keepMatching(SOURCE);
      await settled();
      expect(sent()).toEqual([
        ["delete:e1", "delete:e2", "delete:e3", "delete:e4"],
      ]);
    });
  });

  describe("committing a sort", () => {
    it("renumbers every entry in the sorted order, unfiltered, then resets the sort", async () => {
      await open(SORTED, [["e3", "3", "t3"]]);
      sortedRows = [
        ["e3", "3"],
        ["e1", "1"],
        ["e4", "4"],
        ["e2", "2"],
      ];
      bundle.actions.commitSort(SOURCE);
      await settled();
      // Read without the filter, and without the display.
      const read = vi
        .mocked(compilePlaylist)
        .mock.calls.find((call) => call[5]?.withFilter === false);
      expect(read?.[1].display).toEqual({ custom: "" });
      expect(read?.[1].sort).toEqual({ custom: "\\\\title" });
      expect(sent()).toEqual([
        ["update:e3=1", "update:e1=2", "update:e4=3", "update:e2=4"],
      ]);
      expect(live()?.sort).toEqual({ builtin: { preset: "playlist_order" } });
      expect(live()?.filter.custom).toBe("jazz");

      bundle.actions.undo(SOURCE);
      await settled();
      expect(sent()[1]).toEqual([
        "update:e3=3",
        "update:e1=1",
        "update:e4=4",
        "update:e2=2",
      ]);
      expect(live()?.sort).toEqual({ custom: "\\\\title" });
    });

    it("leaves out entries already in their place", async () => {
      await open(SORTED, [["e3", "3", "t3"]]);
      sortedRows = [
        ["e1", "1"],
        ["e3", "3"],
        ["e2", "2"],
        ["e4", "4"],
      ];
      bundle.actions.commitSort(SOURCE);
      await settled();
      expect(sent()).toEqual([["update:e3=2", "update:e2=3"]]);
    });

    it("does nothing without a sort", async () => {
      await open(FILTERED, [["e3", "3", "t3"]]);
      bundle.actions.commitSort(SOURCE);
      await Promise.resolve();
      expect(
        vi
          .mocked(compilePlaylist)
          .mock.calls.some((call) => call[5]?.withFilter === false),
      ).toBe(false);
      expect(dml).not.toHaveBeenCalled();
    });
  });

  it("reads which conditions apply", async () => {
    await open(PLAIN, []);
    const s = () => bundle.store.getState();
    expect(selectFilterApplied(s(), SOURCE)).toBe(false);
    expect(selectSortApplied(s(), SOURCE)).toBe(false);
    bundle.actions.toggleFilterPreset(SOURCE, "p1");
    expect(selectFilterApplied(s(), SOURCE)).toBe(true);
    bundle.actions.setSectionCustomText(SOURCE, "sort", "  ");
    expect(selectSortApplied(s(), SOURCE)).toBe(false);
    bundle.actions.setSectionCustomText(SOURCE, "sort", "\\\\title");
    expect(selectSortApplied(s(), SOURCE)).toBe(true);
  });
});

describe("adding tracks to a playlist", () => {
  const SOURCE = "00000000-0000-0000-0000-0000000000c1";
  const PLAYLIST = "00000000-0000-0000-0000-0000000000d1";
  let bundle: AppStoreBundle;

  const playlist: Source = {
    id: SOURCE,
    kind: "playlist",
    name: "Road trip",
    createdAt: 0,
    modifiedAt: 0,
    lastPlay: 0,
    definition: "{}",
    parent: null,
    position: 0,
    queryId: null,
    playlistId: PLAYLIST,
  };
  const TRACKS = { records: [], trackIdColumn: 0 };

  const page = () => bundle.store.getState().pages[SOURCE];
  const pending = () => bundle.store.getState().pendingAddToPlaylist;
  /** Each `dml` request's inserts, as `track@position` into `playlist`. */
  const sent = () =>
    vi
      .mocked(dml)
      .mock.calls.map(([req]) =>
        req.operations.map((op) =>
          op.operation === "insert"
            ? `${String(op.values.track)}@${String(op.values.position)} in ${String(op.values.playlist)}`
            : op.operation,
        ),
      );
  /** Waits for the playlist's page's writes and its run to settle. */
  const settled = () =>
    vi.waitFor(() => {
      expect(page()?.writing).toBe(false);
      expect(page()?.running).toBe(false);
    });

  beforeEach(() => {
    vi.mocked(dml).mockReset();
    vi.mocked(dml).mockResolvedValue({});
    vi.mocked(fetchMaxPosition).mockReset();
    vi.mocked(fetchMaxPosition).mockResolvedValue(4.5);
    vi.mocked(compilePlaylist).mockClear();
    vi.mocked(analyzeColumnSources).mockResolvedValue(undefined);
    bundle = createAppStore(fakeEnv());
    bundle.actions.setSchemaJson("{}");
    bundle.store.setState((s) => {
      s.sources = { status: "ready", data: [playlist] };
    });
  });
  afterEach(() => bundle.dispose());

  it("adds the rows' tracks in the order shown, after the last entry", async () => {
    openQueryTab(bundle, "q");
    bundle.actions.setResults(
      "q",
      buildResultFromStringRows([["t2"], [""], ["t1"], ["t2"]]),
      TRACKS,
    );
    // Selected out of order; the row without a track is left out.
    bundle.actions.requestAddToPlaylist("q", new Set([3, 1, 0, 2]));
    expect(pending()).toEqual({ fromTabId: "q", trackIds: ["t2", "t1", "t2"] });

    bundle.actions.confirmAddToPlaylist(SOURCE);
    expect(pending()).toBeNull();
    await vi.waitFor(() => expect(dml).toHaveBeenCalledTimes(1));
    expect(fetchMaxPosition).toHaveBeenCalledWith(PLAYLIST);
    // One above the ceiling of 4.5, then consecutive.
    expect(sent()).toEqual([
      [`t2@6 in ${PLAYLIST}`, `t1@7 in ${PLAYLIST}`, `t2@8 in ${PLAYLIST}`],
    ]);
    // Confirmed once it's written.
    await vi.waitFor(() =>
      expect(bundle.store.getState().toast?.text).toBe(
        "Added 3 tracks to “Road trip”",
      ),
    );
  });

  it("confirms an add with a toast that goes by itself", async () => {
    vi.useFakeTimers();
    try {
      await bundle.actions.addTracksToPlaylist(SOURCE, ["t1"]);
      expect(bundle.store.getState().toast?.text).toBe(
        "Added 1 track to “Road trip”",
      );
      const first = bundle.store.getState().toast!.seq;
      // A second add restarts the clock.
      vi.advanceTimersByTime(TOAST_MS - 1);
      await bundle.actions.addTracksToPlaylist(SOURCE, ["t1", "t2"]);
      expect(bundle.store.getState().toast).toEqual({
        text: "Added 2 tracks to “Road trip”",
        seq: first + 1,
      });
      vi.advanceTimersByTime(TOAST_MS - 1);
      expect(bundle.store.getState().toast).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(bundle.store.getState().toast).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("confirms nothing when the add fails", async () => {
    vi.mocked(dml).mockRejectedValueOnce(new Error("500 nope"));
    await bundle.actions.addTracksToPlaylist(SOURCE, ["t1"]);
    expect(bundle.store.getState().toast).toBeNull();
  });

  it("raises no dialog for rows without tracks", () => {
    openQueryTab(bundle, "q");
    bundle.actions.setResults("q", buildResultFromStringRows([["x"]]), {
      records: [],
    });
    bundle.actions.requestAddToPlaylist("q", [0]);
    expect(pending()).toBeNull();
  });

  it("closes the dialog without adding anything when cancelled", () => {
    openQueryTab(bundle, "q");
    bundle.actions.setResults("q", buildResultFromStringRows([["t1"]]), TRACKS);
    bundle.actions.requestAddToPlaylist("q", [0]);
    bundle.actions.cancelAddToPlaylist();
    expect(pending()).toBeNull();
    bundle.actions.confirmAddToPlaylist(SOURCE);
    expect(fetchMaxPosition).not.toHaveBeenCalled();
    expect(dml).not.toHaveBeenCalled();
  });

  it("reloads the playlist's open page as new rows, outside its history", async () => {
    bundle.actions.openTab(playlist);
    bundle.actions.ensureRun(SOURCE);
    await settled();
    bundle.actions.clickRow(SOURCE, 0, { shift: false, ctrl: false });
    const runs = vi.mocked(compilePlaylist).mock.calls.length;

    const added = bundle.actions.addTracksToPlaylist(SOURCE, ["t9"]);
    // Undo and the page's writes stand down meanwhile.
    expect(page()?.writing).toBe(true);
    await added;
    await settled();
    expect(sent()).toEqual([[`t9@6 in ${PLAYLIST}`]]);
    expect(vi.mocked(compilePlaylist).mock.calls.length).toBe(runs + 1);
    expect(page()?.selection).toBeUndefined();
    expect(page()?.undo.steps).toHaveLength(0);
  });

  it("reloads nothing when the write fails", async () => {
    bundle.actions.openTab(playlist);
    bundle.actions.ensureRun(SOURCE);
    await settled();
    const runs = vi.mocked(compilePlaylist).mock.calls.length;
    vi.mocked(dml).mockRejectedValueOnce(new Error("refused"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    await bundle.actions.addTracksToPlaylist(SOURCE, ["t9"]);
    await settled();
    expect(vi.mocked(compilePlaylist).mock.calls.length).toBe(runs);
    vi.mocked(console.error).mockRestore();
  });

  it("reads the last position only once the add ahead of it has landed", async () => {
    let land!: () => void;
    vi.mocked(dml).mockImplementationOnce(
      () => new Promise((resolve) => (land = () => resolve({}))),
    );
    const first = bundle.actions.addTracksToPlaylist(SOURCE, ["t1"]);
    const second = bundle.actions.addTracksToPlaylist(SOURCE, ["t2"]);
    await vi.waitFor(() => expect(dml).toHaveBeenCalledTimes(1));
    expect(fetchMaxPosition).toHaveBeenCalledTimes(1);

    vi.mocked(fetchMaxPosition).mockResolvedValueOnce(6);
    land();
    await Promise.all([first, second]);
    expect(sent()).toEqual([[`t1@6 in ${PLAYLIST}`], [`t2@7 in ${PLAYLIST}`]]);
  });

  it("does nothing for a source that isn't a playlist", async () => {
    bundle.store.setState((s) => {
      s.sources.data = [{ ...playlist, kind: "query", playlistId: null }];
    });
    await bundle.actions.addTracksToPlaylist(SOURCE, ["t1"]);
    expect(fetchMaxPosition).not.toHaveBeenCalled();
    expect(dml).not.toHaveBeenCalled();
  });
});

describe("dragging result rows", () => {
  const SOURCE = "00000000-0000-0000-0000-0000000000c1";
  const PLAYLIST = "00000000-0000-0000-0000-0000000000d1";
  const QUERY_SOURCE = "00000000-0000-0000-0000-0000000000c2";
  let bundle: AppStoreBundle;

  const playlist: Source = {
    id: SOURCE,
    kind: "playlist",
    name: "Road trip",
    createdAt: 0,
    modifiedAt: 0,
    lastPlay: 0,
    definition: "{}",
    parent: null,
    position: 0,
    queryId: null,
    playlistId: PLAYLIST,
  };
  const query: Source = {
    ...playlist,
    id: QUERY_SOURCE,
    kind: "query",
    queryId: "00000000-0000-0000-0000-0000000000e2",
    playlistId: null,
  };
  const TRACKS = { records: [], trackIdColumn: 0 };
  const plain = { shift: false, ctrl: false };

  const drag = () => bundle.store.getState().rowDrag;
  const selection = (tabId: string) =>
    [...(bundle.store.getState().pages[tabId]?.selection?.rows ?? [])].sort();

  /** A query tab "q" whose four rows hold tracks t1…t4. */
  function openTracks() {
    openQueryTab(bundle, "q");
    bundle.actions.setResults(
      "q",
      buildResultFromStringRows([["t1"], ["t2"], ["t3"], ["t4"]]),
      TRACKS,
    );
  }

  beforeEach(() => {
    vi.mocked(dml).mockReset();
    vi.mocked(dml).mockResolvedValue({});
    vi.mocked(fetchMaxPosition).mockReset();
    vi.mocked(fetchMaxPosition).mockResolvedValue(2);
    bundle = createAppStore(fakeEnv());
    bundle.store.setState((s) => {
      s.sources = { status: "ready", data: [playlist, query] };
    });
  });
  afterEach(() => bundle.dispose());

  it("picks up the selection the held row belongs to, in the order shown", () => {
    openTracks();
    bundle.actions.clickRow("q", 2, plain);
    bundle.actions.clickRow("q", 0, { shift: false, ctrl: true });
    expect(bundle.actions.beginRowDrag("q", 2)).toBe(true);
    expect(drag()).toEqual({
      fromTabId: "q",
      trackIds: ["t1", "t3"],
      entryIds: [],
      over: null,
      gap: null,
    });
    expect(selection("q")).toEqual([0, 2]);
  });

  it("selects a held row outside the selection alone first", () => {
    openTracks();
    bundle.actions.clickRow("q", 0, plain);
    bundle.actions.beginRowDrag("q", 3);
    expect(selection("q")).toEqual([3]);
    expect(drag()?.trackIds).toEqual(["t4"]);
  });

  it("adds a held row to the selection in multi-select mode", () => {
    openTracks();
    bundle.actions.setMultiSelect("q", true);
    bundle.actions.clickRow("q", 0, plain);
    bundle.actions.beginRowDrag("q", 2);
    expect(selection("q")).toEqual([0, 2]);
    expect(drag()?.trackIds).toEqual(["t1", "t3"]);
  });

  it("picks up nothing from rows that aren't tracks", () => {
    openQueryTab(bundle, "q");
    bundle.actions.setResults("q", buildResultFromStringRows([["x"]]), {
      records: [],
    });
    expect(bundle.actions.beginRowDrag("q", 0)).toBe(false);
    expect(drag()).toBeNull();
    expect(selection("q")).toEqual([]);
  });

  it("is taken only by a playlist", () => {
    openTracks();
    bundle.actions.beginRowDrag("q", 0);
    bundle.actions.hoverRowDrag(QUERY_SOURCE);
    expect(drag()?.over).toBeNull();
    bundle.actions.hoverRowDrag(SOURCE);
    expect(drag()?.over).toBe(SOURCE);
    bundle.actions.hoverRowDrag(null);
    expect(drag()?.over).toBeNull();
  });

  it("adds its tracks to the end of the playlist it's dropped on", async () => {
    openTracks();
    bundle.actions.clickRow("q", 1, plain);
    bundle.actions.clickRow("q", 3, { shift: true, ctrl: false });
    bundle.actions.beginRowDrag("q", 2);
    bundle.actions.hoverRowDrag(SOURCE);
    expect(bundle.actions.endRowDrag(true)).toBe(true);
    expect(drag()).toBeNull();
    await vi.waitFor(() => expect(dml).toHaveBeenCalledTimes(1));
    expect(fetchMaxPosition).toHaveBeenCalledWith(PLAYLIST);
    const inserted = vi
      .mocked(dml)
      .mock.calls[0][0].operations.map((op) =>
        op.operation === "insert"
          ? `${String(op.values.track)}@${String(op.values.position)}`
          : op.operation,
      );
    expect(inserted).toEqual(["t2@3", "t3@4", "t4@5"]);
  });

  it("adds nothing when called off, or let go over no playlist", () => {
    openTracks();
    bundle.actions.beginRowDrag("q", 0);
    bundle.actions.hoverRowDrag(SOURCE);
    expect(bundle.actions.endRowDrag(false)).toBe(false);
    expect(drag()).toBeNull();

    bundle.actions.beginRowDrag("q", 0);
    expect(bundle.actions.endRowDrag(true)).toBe(false);
    expect(fetchMaxPosition).not.toHaveBeenCalled();
    expect(dml).not.toHaveBeenCalled();
  });

  it("carries a playlist's entries, and isn't taken by that playlist", () => {
    bundle.actions.openTab(playlist);
    bundle.actions.setResults(
      SOURCE,
      buildResultFromStringRows([
        ["e1", "1", "t1"],
        ["e2", "2", "t2"],
        ["e3", "3", "t1"],
      ]),
      { records: [], trackIdColumn: 2 },
    );
    bundle.actions.clickRow(SOURCE, 0, plain);
    bundle.actions.clickRow(SOURCE, 2, { shift: false, ctrl: true });
    bundle.actions.beginRowDrag(SOURCE, 0);
    expect(drag()).toEqual({
      fromTabId: SOURCE,
      trackIds: ["t1", "t1"],
      entryIds: ["e1", "e3"],
      over: null,
      gap: null,
    });
    bundle.actions.hoverRowDrag(SOURCE);
    expect(drag()?.over).toBeNull();
  });
});

describe("rearranging a playlist's rows", () => {
  const SOURCE = "00000000-0000-0000-0000-0000000000c1";
  const PLAYLIST = "00000000-0000-0000-0000-0000000000d1";
  const OTHER = "00000000-0000-0000-0000-0000000000c3";
  let bundle: AppStoreBundle;

  /** The playlist's entries as stored: e1…e5, holding tracks t1…t5, at
   * positions 6…10. */
  const ENTRIES = [6, 7, 8, 9, 10].map((position, i) => ({
    id: `e${i + 1}`,
    track: `t${i + 1}`,
    position,
  }));
  /** `entries` as the page's rows: their `$id` and `$position` columns, then
   * the track. */
  const rowsOf = (entries: readonly { id: string; position: number }[]) =>
    entries.map((e) => [e.id, String(e.position), "x"]);
  /** The rows the page's runs bring back, and the ones a sorted read does. */
  let pageRows: string[][];
  let sortedRows: string[][];

  const page = () => bundle.store.getState().pages[SOURCE];
  const live = () => selectPageTab(bundle.store.getState(), SOURCE)?.live;
  const drag = () => bundle.store.getState().rowDrag;
  /** The entry each row on screen lists, in order. */
  const shown = () => {
    const result = page()?.result;
    if (!result) return [];
    return Array.from(
      { length: result.rowCount },
      (_, row) => rowEntry(result, row)?.id,
    );
  };
  const selection = () =>
    [...(page()?.selection?.rows ?? [])].sort((a, b) => a - b);
  /** Each `dml` request's operations, as `id=position` updates. */
  const sent = () =>
    vi
      .mocked(dml)
      .mock.calls.map(([req]) =>
        req.operations.map((op) =>
          op.operation === "update"
            ? `${op.where.id}=${String(op.values.position)}`
            : op.operation,
        ),
      );
  const settled = () =>
    vi.waitFor(() => {
      expect(page()?.writing).toBe(false);
      expect(page()?.running).toBe(false);
    });

  async function open(def: object, rows: string[][]) {
    pageRows = rows;
    bundle.actions.openTab({
      id: SOURCE,
      name: "Road trip",
      definition: JSON.stringify(def),
      kind: "playlist",
      playlistId: PLAYLIST,
    });
    bundle.actions.ensureRun(SOURCE);
    await settled();
  }

  /** Selects `rows` (a click, then Ctrl-clicks), picks them up by the first,
   * and lets go over gap `gap`. */
  function drop(rows: number[], gap: number): boolean {
    bundle.actions.clickRow(SOURCE, rows[0], { shift: false, ctrl: false });
    for (const row of rows.slice(1)) {
      bundle.actions.clickRow(SOURCE, row, { shift: false, ctrl: true });
    }
    bundle.actions.beginRowDrag(SOURCE, rows[0]);
    bundle.actions.hoverRowDrag(null, gap);
    return bundle.actions.endRowDrag(true);
  }

  const PLAIN = {
    filter: { custom: "", presets: [] },
    sort: { builtin: { preset: "playlist_order" } },
    display: { custom: "$title" },
  };
  const FILTERED = { ...PLAIN, filter: { custom: "jazz", presets: [] } };
  const SORTED = { ...FILTERED, sort: { custom: "\\\\title" } };

  beforeEach(() => {
    vi.mocked(dml).mockReset();
    vi.mocked(dml).mockResolvedValue({});
    vi.mocked(fetchPlaylistEntries).mockReset();
    vi.mocked(fetchPlaylistEntries).mockImplementation(() =>
      Promise.resolve(ENTRIES.map((e) => ({ ...e }))),
    );
    vi.mocked(analyzeColumnSources).mockResolvedValue(undefined);
    vi.mocked(compilePlaylist).mockReset();
    vi.mocked(compilePlaylist).mockImplementation(
      (_id, _def, _presets, _schema, _prelude, options) => ({
        sql: options?.withFilter === false ? "sorted" : "page",
        columnAnnotations: [],
        queryAnnotation: null,
      }),
    );
    vi.mocked(runSql).mockImplementation((sql) =>
      Promise.resolve({ sql } as never),
    );
    vi.mocked(buildResultFromArrow).mockImplementation((table) =>
      buildResultFromStringRows(
        (table as unknown as { sql: string }).sql === "sorted"
          ? sortedRows
          : pageRows,
      ),
    );
    bundle = createAppStore(fakeEnv());
    bundle.actions.setSchemaJson("{}");
  });
  afterEach(() => {
    bundle.dispose();
    vi.mocked(runSql).mockReset();
    vi.mocked(runSql).mockResolvedValue({} as never);
    vi.mocked(buildResultFromArrow).mockReset();
    vi.mocked(buildResultFromArrow).mockReturnValue(
      buildResultFromStringRows([["r"]]),
    );
  });

  it("shows the rows in their new place at once, and writes positions between their neighbors", async () => {
    await open(PLAIN, rowsOf(ENTRIES));
    expect(drop([2, 3, 4], 1)).toBe(true);
    expect(drag()).toBeNull();
    // At once: the same rows reordered, the moved ones still selected, and
    // the grid keeping its place.
    expect(shown()).toEqual(["e1", "e3", "e4", "e5", "e2"]);
    expect(selection()).toEqual([1, 2, 3]);
    expect(page()?.resultIsRefresh).toBe(true);
    expect(page()?.writing).toBe(true);

    // The reload brings back the order now stored.
    pageRows = [
      ["e1", "6", "x"],
      ["e3", "6.25", "x"],
      ["e4", "6.5", "x"],
      ["e5", "6.75", "x"],
      ["e2", "7", "x"],
    ];
    await settled();
    // Between 6 and 7, evenly spaced, in one request.
    expect(sent()).toEqual([["e3=6.25", "e4=6.5", "e5=6.75"]]);
    expect(vi.mocked(compilePlaylist).mock.calls.length).toBe(2);
    expect(shown()).toEqual(["e1", "e3", "e4", "e5", "e2"]);
    expect(selection()).toEqual([1, 2, 3]);
    expect(page()?.resultIsRefresh).toBe(true);
    expect(page()?.undo.steps).toHaveLength(1);

    // One step, undone by moving them back.
    pageRows = rowsOf(ENTRIES);
    bundle.actions.undo(SOURCE);
    await settled();
    expect(sent()[1]).toEqual(["e3=8", "e4=9", "e5=10"]);
    expect(shown()).toEqual(["e1", "e2", "e3", "e4", "e5"]);
  });

  it("drops at the very top and bottom on whole numbers past the edges", async () => {
    await open(PLAIN, rowsOf(ENTRIES));
    drop([4], 0);
    await settled();
    expect(sent()).toEqual([["e5=5"]]);

    pageRows = rowsOf(ENTRIES);
    drop([0, 1], 5);
    await settled();
    expect(sent()[1]).toEqual(["e1=11", "e2=12"]);
  });

  it("renumbers the whole playlist when the neighbors are too close", async () => {
    const close = [
      { id: "e1", track: "t1", position: 1 },
      { id: "e2", track: "t2", position: 1 + Number.EPSILON },
      { id: "e3", track: "t3", position: 2 },
      { id: "e4", track: "t4", position: 3 },
    ];
    vi.mocked(fetchPlaylistEntries).mockResolvedValue(close);
    await open(PLAIN, rowsOf(close));
    drop([3], 1);
    await settled();
    expect(sent()).toEqual([["e4=2", "e2=3", "e3=4"]]);
  });

  it("goes between the visible neighbors under a filter, leaving hidden entries be", async () => {
    await open(FILTERED, rowsOf([ENTRIES[0], ENTRIES[3], ENTRIES[4]]));
    drop([2], 1);
    expect(shown()).toEqual(["e1", "e5", "e4"]);
    await settled();
    // Between e1 (6) and e4 (9); e2 and e3 aren't on screen.
    expect(sent()).toEqual([["e5=7.5"]]);
    expect(live()?.filter.custom).toBe("jazz");
  });

  it("under a sort, renumbers everything in the sorted order with the move made, and resets the sort, as one step", async () => {
    // Sorted descending; the filter shows e5, e3 and e1.
    sortedRows = rowsOf([...ENTRIES].reverse());
    await open(SORTED, rowsOf([ENTRIES[4], ENTRIES[2], ENTRIES[0]]));
    drop([2], 1);
    expect(shown()).toEqual(["e5", "e1", "e3"]);
    await settled();
    // The full sorted order is e5 e4 e3 e2 e1; e1 goes right after e5.
    expect(sent()).toEqual([["e5=1", "e1=2", "e4=3", "e3=4", "e2=5"]]);
    expect(live()?.sort).toEqual({ builtin: { preset: "playlist_order" } });
    expect(live()?.filter.custom).toBe("jazz");
    expect(page()?.undo.steps).toHaveLength(1);

    bundle.actions.undo(SOURCE);
    await settled();
    expect(sent()[1]).toEqual(["e5=10", "e1=6", "e4=9", "e3=8", "e2=7"]);
    expect(live()?.sort).toEqual({ custom: "\\\\title" });
  });

  it("reloads the stored order when the write fails, with the moved entries still selected", async () => {
    await open(PLAIN, rowsOf(ENTRIES));
    vi.mocked(dml).mockRejectedValueOnce(new Error("refused"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    drop([4], 0);
    expect(shown()).toEqual(["e5", "e1", "e2", "e3", "e4"]);
    await settled();
    expect(shown()).toEqual(["e1", "e2", "e3", "e4", "e5"]);
    expect(selection()).toEqual([4]);
    expect(page()?.undo.steps).toHaveLength(0);
    vi.mocked(console.error).mockRestore();
  });

  it("only offers a drop that moves something, while nothing writes to the playlist", async () => {
    await open(PLAIN, rowsOf(ENTRIES));
    bundle.actions.clickRow(SOURCE, 2, { shift: false, ctrl: false });
    bundle.actions.clickRow(SOURCE, 3, { shift: false, ctrl: true });
    bundle.actions.beginRowDrag(SOURCE, 2);
    // Either side of the rows in hand, or between them, moves nothing.
    for (const gap of [2, 3, 4]) {
      bundle.actions.hoverRowDrag(null, gap);
      expect(drag()?.gap).toBeNull();
    }
    bundle.actions.hoverRowDrag(null, 5);
    expect(drag()?.gap).toBe(5);
    // Rows that aren't tracks don't go to another playlist.
    bundle.store.setState((s) => {
      s.sources = {
        status: "ready",
        data: [
          {
            id: OTHER,
            kind: "playlist",
            name: "Other",
            createdAt: 0,
            modifiedAt: 0,
            lastPlay: 0,
            definition: "{}",
            parent: null,
            position: 0,
            queryId: null,
            playlistId: "00000000-0000-0000-0000-0000000000d3",
          },
        ],
      };
    });
    bundle.actions.hoverRowDrag(OTHER, null);
    expect(drag()?.over).toBeNull();
    expect(drag()?.gap).toBeNull();
    bundle.actions.endRowDrag(false);

    // A write in flight blocks a rearrangement.
    let land!: () => void;
    vi.mocked(dml).mockImplementationOnce(
      () => new Promise((resolve) => (land = () => resolve({}))),
    );
    bundle.actions.removeRows(SOURCE, [0]);
    await vi.waitFor(() => expect(dml).toHaveBeenCalledTimes(1));
    bundle.actions.beginRowDrag(SOURCE, 2);
    bundle.actions.hoverRowDrag(null, 5);
    expect(drag()?.gap).toBeNull();
    expect(bundle.actions.endRowDrag(true)).toBe(false);
    land();
    await settled();
    expect(sent()).toEqual([["delete"]]);
  });

  it("isn't offered on a query's page", () => {
    openQueryTab(bundle, "q");
    bundle.actions.setResults(
      "q",
      buildResultFromStringRows([["t1"], ["t2"], ["t3"]]),
      { records: [], trackIdColumn: 0 },
    );
    bundle.actions.beginRowDrag("q", 2);
    bundle.actions.hoverRowDrag(null, 0);
    expect(drag()?.gap).toBeNull();
    expect(bundle.actions.endRowDrag(true)).toBe(false);
    expect(dml).not.toHaveBeenCalled();
  });
});

describe("field metadata", () => {
  let bundle: AppStoreBundle;
  beforeEach(() => {
    vi.mocked(metadataFieldList).mockClear();
    vi.mocked(metadataFieldSetVisible).mockClear();
    vi.mocked(metadataFieldSetOrder).mockClear();
    vi.mocked(metadataFieldSetDisplay).mockClear();
    vi.mocked(metadataFieldSetSorting).mockClear();
    vi.mocked(metadataFieldResetOrder).mockClear();
    bundle = createAppStore(fakeEnv());
    // With a table of the user's, `concert`, which the app has no built-ins
    // for, beside the app's own, which it has.
    bundle.actions.setSchemaJson(FIXTURE_OWN_SCHEMA_JSON);
  });
  afterEach(() => bundle.dispose());
  const state = () => bundle.store.getState();
  const metadata = (table: string) => selectTableMetadata(state(), table);
  const fieldMeta = (visible: boolean, order: number | null) => ({
    ...defaultFieldMetadata(),
    visible,
    order,
  });
  const TITLE: FieldRef = { columnName: "title" };
  const entry = (table: string, field: FieldRef) =>
    metadata(table)[fieldRefKey(field)];
  /** The user's own row for `field`: what overrides the app's. */
  const row = (table: string, field: FieldRef) =>
    state().fieldMetadata.data[table]?.[fieldRefKey(field)];
  const fieldsOf = (table: string) =>
    defaultFields(
      state().schema.tables,
      table,
      state().computedColumns.data,
      selectEffectiveContextualQueries(state()),
    );
  /** `table`'s fields, as the form lists them. */
  const shown = (table: string) =>
    orderFields(fieldsOf(table), metadata(table)).map(fieldRef);
  const concertFields = () => fieldsOf("concert").map(fieldRef);
  /** Lets the queued writes reach the mocks. */
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  it("loads rows by table and field", async () => {
    vi.mocked(metadataFieldList).mockResolvedValueOnce([
      {
        schemaName: "main",
        tableName: "track",
        field: TITLE,
        visible: false,
        order: 2,
        display: "$a",
        sorting: null,
      },
    ]);
    await bundle.actions.loadFieldMetadata();
    expect(state().fieldMetadata.status).toBe("ready");
    expect(state().fieldMetadata.data).toEqual({
      track: {
        [fieldRefKey(TITLE)]: {
          visible: false,
          order: 2,
          display: "$a",
          sorting: null,
        },
      },
    });
    expect(entry("track", TITLE)).toEqual({
      ...fieldMeta(false, 2),
      display: "$a",
    });
  });

  describe("the Querydown behind a field's embedded records", () => {
    const IDLE = 5000;
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("shows at once, and writes the last of a burst once the app goes quiet", async () => {
      const { setFieldQuerydown } = bundle.actions;
      setFieldQuerydown("track", TITLE, "display", "$a");
      setFieldQuerydown("track", TITLE, "display", "$a $b");
      expect(
        selectFieldQuerydownOverride(state(), "track", TITLE, "display"),
      ).toBe("$a $b");
      await vi.advanceTimersByTimeAsync(IDLE - 1);
      expect(metadataFieldSetDisplay).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(metadataFieldSetDisplay).toHaveBeenCalledTimes(1);
      expect(metadataFieldSetDisplay).toHaveBeenCalledWith({
        schemaName: "main",
        tableName: "track",
        field: TITLE,
        display: "$a $b",
      });
    });

    it("keeps a field's display and sorting apart, and the rest of its row", async () => {
      bundle.actions.setFieldHidden("track", TITLE, true);
      bundle.actions.setFieldQuerydown("track", TITLE, "display", "$a");
      bundle.actions.setFieldQuerydown("track", TITLE, "sorting", "\\\\a");
      expect(row("track", TITLE)).toEqual({
        visible: false,
        order: null,
        display: "$a",
        sorting: "\\\\a",
      });
      await vi.advanceTimersByTimeAsync(IDLE);
      expect(metadataFieldSetDisplay).toHaveBeenCalledTimes(1);
      expect(metadataFieldSetSorting).toHaveBeenCalledWith({
        schemaName: "main",
        tableName: "track",
        field: TITLE,
        sorting: "\\\\a",
      });
    });

    it("sends what's held back when the user leaves the editor", async () => {
      bundle.actions.setFieldQuerydown("track", TITLE, "display", "$a");
      bundle.actions.flushFieldQuerydown("track", TITLE, "display");
      await vi.advanceTimersByTimeAsync(0);
      expect(metadataFieldSetDisplay).toHaveBeenCalledTimes(1);
    });

    it("restores the default straight away, ahead of any edit held back", async () => {
      bundle.actions.setFieldQuerydown("track", TITLE, "display", "$a");
      bundle.actions.setFieldQuerydown("track", TITLE, "display", null);
      expect(
        selectFieldQuerydownOverride(state(), "track", TITLE, "display"),
      ).toBeNull();
      await vi.advanceTimersByTimeAsync(0);
      expect(metadataFieldSetDisplay).toHaveBeenCalledTimes(1);
      expect(metadataFieldSetDisplay).toHaveBeenCalledWith({
        schemaName: "main",
        tableName: "track",
        field: TITLE,
        display: null,
      });
    });

    it("puts back what's stored when a write fails", async () => {
      vi.mocked(metadataFieldSetDisplay).mockRejectedValueOnce(new Error("no"));
      vi.mocked(metadataFieldList).mockResolvedValueOnce([]);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      bundle.actions.setFieldQuerydown("track", TITLE, "display", "$a");
      bundle.actions.flushFieldQuerydown("track", TITLE, "display");
      await vi.advanceTimersByTimeAsync(0);
      expect(
        selectFieldQuerydownOverride(state(), "track", TITLE, "display"),
      ).toBeNull();
      error.mockRestore();
    });
  });

  it("reads as nothing customized when the list fails", async () => {
    vi.mocked(metadataFieldList).mockRejectedValueOnce(new Error("nope"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await bundle.actions.loadFieldMetadata();
    expect(state().fieldMetadata.status).toBe("error");
    expect(state().fieldMetadata.data).toEqual({});
    // The app's own are still in force.
    expect(entry("track", { columnName: "id" })?.visible).toBe(false);
    error.mockRestore();
  });

  it("hides and un-hides a field at once, then writes it", async () => {
    bundle.actions.setFieldHidden("track", TITLE, true);
    expect(entry("track", TITLE)?.visible).toBe(false);
    expect(row("track", TITLE)).toEqual({
      visible: false,
      order: null,
      display: null,
      sorting: null,
    });
    await settle();
    expect(metadataFieldSetVisible).toHaveBeenLastCalledWith({
      schemaName: "main",
      tableName: "track",
      field: TITLE,
      visible: false,
    });

    // Shown is what the app has it, so the row says nothing, and goes.
    bundle.actions.setFieldHidden("track", TITLE, false);
    expect(entry("track", TITLE)?.visible).toBe(true);
    expect(row("track", TITLE)).toBeUndefined();
    await settle();
    expect(metadataFieldSetVisible).toHaveBeenLastCalledWith({
      schemaName: "main",
      tableName: "track",
      field: TITLE,
      visible: null,
    });
  });

  it("un-hides a field the app hides, and gives it back to the app", async () => {
    const ID: FieldRef = { columnName: "id" };
    expect(entry("track", ID)?.visible).toBe(false);
    bundle.actions.setFieldHidden("track", ID, false);
    expect(entry("track", ID)?.visible).toBe(true);
    expect(row("track", ID)?.visible).toBe(true);
    await settle();
    expect(metadataFieldSetVisible).toHaveBeenLastCalledWith({
      schemaName: "main",
      tableName: "track",
      field: ID,
      visible: true,
    });

    bundle.actions.setFieldHidden("track", ID, true);
    expect(entry("track", ID)?.visible).toBe(false);
    expect(row("track", ID)).toBeUndefined();
    await settle();
    expect(metadataFieldSetVisible).toHaveBeenLastCalledWith({
      schemaName: "main",
      tableName: "track",
      field: ID,
      visible: null,
    });
  });

  it("writes a multi-record field as the link it stands for", async () => {
    const link = fieldsOf("album")
      .map(fieldRef)
      .find((field) => "multiLink" in field);
    expect(link).toEqual({
      multiLink: { relatedTableName: "track", fkColumnName: "album" },
    });
    bundle.actions.setFieldHidden("album", link!, true);
    expect(entry("album", link!)?.visible).toBe(false);
    await settle();
    expect(metadataFieldSetVisible).toHaveBeenLastCalledWith({
      schemaName: "main",
      tableName: "album",
      field: link,
      visible: false,
    });
  });

  it("keeps showing hidden fields while any is hidden, the app's included", () => {
    bundle.actions.setFieldHidden("concert", { columnName: "venue" }, true);
    bundle.actions.setShowHiddenFields(true);
    bundle.actions.setFieldHidden("concert", { columnName: "venue" }, false);
    // `track.id`, for one, is still hidden: the app hides it.
    expect(state().showHiddenFields).toBe(true);
  });

  it("resequences the whole table on its first move", async () => {
    const refs = concertFields();
    expect(refs.length).toBeGreaterThan(2);
    const [first, second] = refs;

    expect(bundle.actions.moveField("concert", second, undefined, first)).toBe(
      true,
    );
    const expected = [second, first, ...refs.slice(2)];
    expected.forEach((field, i) =>
      expect(entry("concert", field)).toEqual(fieldMeta(true, i + 1)),
    );
    await settle();
    expect(metadataFieldSetOrder).toHaveBeenLastCalledWith({
      schemaName: "main",
      tableName: "concert",
      orders: expected.map((field, i) => ({ field, order: i + 1 })),
    });
  });

  it("writes the app's order with the first move on one of its tables", async () => {
    const before = shown("album");
    expect(selectFieldsArranged(state(), "album")).toBe(false);
    const [first, second] = before;
    expect(bundle.actions.moveField("album", second, undefined, first)).toBe(
      true,
    );
    // Only the field moved has moved.
    expect(shown("album")).toEqual([second, first, ...before.slice(2)]);
    expect(selectFieldsArranged(state(), "album")).toBe(true);
    // Every field the app places has a key of the user's now, so a release
    // that changes the app's can't reshuffle them.
    const keyed = before.filter((f) => row("album", f)?.order != null);
    expect(keyed).toEqual(before);
    await settle();
    expect(metadataFieldSetOrder).toHaveBeenCalledTimes(1);
    const { orders } = vi.mocked(metadataFieldSetOrder).mock.calls[0][0];
    expect(orders).toHaveLength(before.length);
    // What's hidden stays the app's to say.
    expect(row("album", { columnName: "id" })?.visible).toBeNull();
    expect(entry("album", { columnName: "id" })?.visible).toBe(false);
  });

  it("puts the app's order back when the arrangement is reset", async () => {
    const before = shown("album");
    const [first, second] = before;
    bundle.actions.setFieldHidden("album", second, true);
    bundle.actions.setFieldQuerydown("album", first, "display", "$x");
    bundle.actions.moveField("album", second, undefined, first);
    expect(shown("album")).not.toEqual(before);

    bundle.actions.resetFieldArrangement("album");
    expect(shown("album")).toEqual(before);
    expect(selectFieldsArranged(state(), "album")).toBe(false);
    // Only the rows with something else to say are left, and they still say it.
    expect(Object.keys(state().fieldMetadata.data.album ?? {})).toHaveLength(2);
    expect(entry("album", second)?.visible).toBe(false);
    expect(entry("album", first)?.display).toBe("$x");
    await settle();
    expect(metadataFieldResetOrder).toHaveBeenCalledWith({
      schemaName: "main",
      tableName: "album",
    });

    // Nothing arranged, nothing to reset.
    bundle.actions.resetFieldArrangement("album");
    await settle();
    expect(metadataFieldResetOrder).toHaveBeenCalledTimes(1);
  });

  it("writes only the moved field once the table is sequenced", async () => {
    const refs = concertFields();
    const [first, second] = refs;
    bundle.actions.moveField("concert", second, undefined, first);
    await settle();

    // Back where it was: after `first`, which now holds 2, and before the third
    // field, which holds 3.
    expect(bundle.actions.moveField("concert", second, first, refs[2])).toBe(
      true,
    );
    expect(entry("concert", second).order).toBe(2.5);
    await settle();
    expect(metadataFieldSetOrder).toHaveBeenLastCalledWith({
      schemaName: "main",
      tableName: "concert",
      orders: [{ field: second, order: 2.5 }],
    });
  });

  it("leaves a field's visibility alone when moving it", () => {
    const [first, second] = concertFields();
    bundle.actions.setFieldHidden("concert", second, true);
    bundle.actions.moveField("concert", second, undefined, first);
    expect(entry("concert", second)).toEqual(fieldMeta(false, 1));
  });

  it("writes nothing for a move that goes nowhere", async () => {
    const [first, second, third] = shown("album");
    expect(bundle.actions.moveField("album", second, first, third)).toBe(false);
    await settle();
    expect(metadataFieldSetOrder).not.toHaveBeenCalled();
  });

  it("sends writes one at a time, in order", async () => {
    let finishFirst = () => {};
    vi.mocked(metadataFieldSetVisible).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = () => resolve(null);
        }),
    );
    bundle.actions.setFieldHidden("track", TITLE, true);
    bundle.actions.setFieldHidden("track", TITLE, false);
    await settle();
    expect(metadataFieldSetVisible).toHaveBeenCalledTimes(1);
    finishFirst();
    await settle();
    expect(metadataFieldSetVisible).toHaveBeenCalledTimes(2);
  });

  it("puts what's stored back on screen when a write fails", async () => {
    vi.mocked(metadataFieldSetVisible).mockRejectedValueOnce(new Error("nope"));
    vi.mocked(metadataFieldList).mockResolvedValueOnce([]);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    bundle.actions.setFieldHidden("track", TITLE, true);
    expect(entry("track", TITLE)?.visible).toBe(false);
    await settle();
    expect(row("track", TITLE)).toBeUndefined();
    expect(entry("track", TITLE)?.visible).toBe(true);
    error.mockRestore();
  });
});

describe("contextual queries", () => {
  let bundle: AppStoreBundle;
  beforeEach(() => {
    vi.mocked(dml).mockClear();
    vi.mocked(metadataFieldSetOrder).mockClear();
    bundle = createAppStore(fakeEnv());
    bundle.actions.setSchemaJson(FIXTURE_SCHEMA_JSON);
  });
  afterEach(() => bundle.dispose());
  const state = () => bundle.store.getState();
  const queries = () => state().contextualQueries.data;
  /** Lets the queued writes reach the mocks. */
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  const operations = (call: number) =>
    vi.mocked(dml).mock.calls[call]?.[0].operations;

  it("adds one, seeded, and places its field last", async () => {
    const id = bundle.actions.addContextualQuery(
      "artist",
      " Credits ",
      "credit",
    );
    expect(queries()).toEqual([
      {
        id,
        tableName: "artist",
        name: "Credits",
        definition: expect.objectContaining({
          base: "credit",
          filter: { custom: "artist.id:@id", presets: [] },
        }) as unknown,
      },
    ]);
    const field: FieldRef = { contextualQuery: id };
    const placed = orderFields(
      defaultFields(
        state().schema.tables,
        "artist",
        state().computedColumns.data,
        selectEffectiveContextualQueries(state()),
      ),
      selectTableMetadata(state(), "artist"),
    ).map(fieldRef);
    expect(placed.at(-1)).toEqual(field);

    await settle();
    expect(operations(0)).toEqual([
      expect.objectContaining({
        operation: "insert",
        schema: "metadata",
        table: "contextual_query",
        values: expect.objectContaining({
          id,
          table_name: "artist",
          name: "Credits",
        }) as unknown,
      }),
    ]);
    // The order goes out once the query it's about exists.
    await settle();
    expect(metadataFieldSetOrder).toHaveBeenCalledTimes(1);
  });

  it("names one left blank after the default", () => {
    bundle.actions.addContextualQuery("artist", "  ", "credit");
    expect(queries()[0]?.name).toBe("query");
  });

  it("renames one, leaving it be for a blank name", async () => {
    const id = bundle.actions.addContextualQuery("artist", "a", "credit");
    await settle();
    bundle.actions.renameContextualQuery(id, "  ");
    bundle.actions.renameContextualQuery(id, "b ");
    expect(queries()[0]?.name).toBe("b");
    await settle();
    expect(vi.mocked(dml)).toHaveBeenCalledTimes(2);
    expect(operations(1)).toEqual([
      {
        operation: "update",
        id: "op1",
        schema: "metadata",
        table: "contextual_query",
        where: { id },
        values: { name: "b" },
      },
    ]);
  });

  describe("an edit to its Querydown", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("shows at once, and is written once the app goes quiet", async () => {
      const id = bundle.actions.addContextualQuery("artist", "a", "credit");
      await vi.advanceTimersByTimeAsync(0);
      vi.mocked(dml).mockClear();
      bundle.actions.setContextualQuerySection(id, "filter", "artist:=@id");
      expect(queries()[0]?.definition?.filter.custom).toBe("artist:=@id");
      await vi.advanceTimersByTimeAsync(4999);
      expect(dml).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(dml).toHaveBeenCalledTimes(1);
      const values = operations(0)?.[0];
      expect(values).toMatchObject({ operation: "update", where: { id } });
    });

    it("goes out as the user leaves the editor", async () => {
      const id = bundle.actions.addContextualQuery("artist", "a", "credit");
      await vi.advanceTimersByTimeAsync(0);
      vi.mocked(dml).mockClear();
      bundle.actions.setContextualQuerySection(id, "sort", "\\\\role");
      bundle.actions.flushContextualQuery(id);
      await vi.advanceTimersByTimeAsync(0);
      expect(dml).toHaveBeenCalledTimes(1);
    });

    it("is replaced by a new base, which starts it over and goes out at once", async () => {
      const id = bundle.actions.addContextualQuery("artist", "a", "credit");
      await vi.advanceTimersByTimeAsync(0);
      vi.mocked(dml).mockClear();
      bundle.actions.setContextualQuerySection(id, "sort", "\\\\role");
      bundle.actions.setContextualQueryBase(id, "artist");
      const definition = queries()[0]?.definition;
      expect(definition?.base).toBe("artist");
      // A query on its own table has nothing to guess a filter from.
      expect(definition?.filter.custom).toBe("");
      expect(definition?.sort).not.toEqual({ custom: "\\\\role" });
      await vi.advanceTimersByTimeAsync(0);
      expect(dml).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(dml).toHaveBeenCalledTimes(1);

      // The same table again changes nothing.
      bundle.actions.setContextualQueryBase(id, "artist");
      await vi.advanceTimersByTimeAsync(0);
      expect(dml).toHaveBeenCalledTimes(1);
    });

    it("is dropped with the query it was to", async () => {
      const id = bundle.actions.addContextualQuery("artist", "a", "credit");
      await vi.advanceTimersByTimeAsync(0);
      vi.mocked(dml).mockClear();
      bundle.actions.setContextualQuerySection(id, "filter", "artist:=@id");
      bundle.actions.removeContextualQuery(id);
      expect(queries()).toEqual([]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(dml).toHaveBeenCalledTimes(1);
      expect(operations(0)).toEqual([
        {
          operation: "delete",
          id: "op1",
          schema: "metadata",
          table: "contextual_query",
          where: { id },
        },
      ]);
    });
  });

  describe("one of the app's", () => {
    const ALBUMS = BUILT_IN_CONTEXTUAL_QUERY_IDS.artistAlbums;
    const albums = () => selectContextualQuery(state(), ALBUMS);
    /** Whether the override is stored, as the write asks before it goes. */
    const stored = (yes: boolean) =>
      vi.mocked(runSqlScalar).mockResolvedValueOnce(yes ? "1" : "0");
    beforeEach(() => vi.mocked(runSqlScalar).mockReset());

    it("is listed, as the app has it, with no row of the user's", () => {
      expect(queries()).toEqual([]);
      expect(albums()).toMatchObject({
        tableName: "artist",
        name: "albums",
        builtIn: true,
        customized: false,
      });
    });

    it("is renamed by an override, made by an insert, then updated", async () => {
      stored(false);
      bundle.actions.renameContextualQuery(ALBUMS, " records ");
      expect(queries()).toEqual([
        { id: ALBUMS, tableName: "artist", name: "records", definition: null },
      ]);
      expect(albums()).toMatchObject({ name: "records", customized: true });
      await settle();
      expect(operations(0)).toEqual([
        {
          operation: "insert",
          id: "op1",
          schema: "metadata",
          table: "contextual_query",
          values: {
            id: ALBUMS,
            table_name: "artist",
            name: "records",
            query: null,
          },
        },
      ]);

      stored(true);
      bundle.actions.renameContextualQuery(ALBUMS, "discs");
      await settle();
      expect(operations(1)).toEqual([
        {
          operation: "update",
          id: "op1",
          schema: "metadata",
          table: "contextual_query",
          where: { id: ALBUMS },
          values: { name: "discs", query: null },
        },
      ]);
    });

    it("goes back to the app's name, and the override with it, when renamed to it", async () => {
      stored(false);
      bundle.actions.renameContextualQuery(ALBUMS, "records");
      await settle();
      stored(true);
      bundle.actions.renameContextualQuery(ALBUMS, "albums");
      expect(queries()).toEqual([]);
      expect(albums()?.customized).toBe(false);
      await settle();
      expect(operations(1)).toEqual([
        expect.objectContaining({ operation: "delete", where: { id: ALBUMS } }),
      ]);
    });

    it("is rewritten by an override holding its whole query", async () => {
      vi.useFakeTimers();
      try {
        stored(false);
        bundle.actions.setContextualQuerySection(ALBUMS, "sort", "\\\\title");
        const definition = albums()?.definition;
        expect(definition?.sort).toEqual({ custom: "\\\\title" });
        expect(definition?.filter.custom).toBe(
          "++#track{++#credit{artist.id:@id}}",
        );
        expect(queries()[0]).toMatchObject({ name: null, definition });
        bundle.actions.flushContextualQuery(ALBUMS);
        await vi.advanceTimersByTimeAsync(0);
        expect(operations(0)?.[0]).toMatchObject({
          operation: "insert",
          values: {
            id: ALBUMS,
            name: null,
            query: definitionToStored(definition!),
          },
        });
      } finally {
        vi.useRealTimers();
      }
    });

    it("goes back to the app's query, keeping its name", async () => {
      stored(false);
      bundle.actions.renameContextualQuery(ALBUMS, "records");
      bundle.actions.setContextualQueryBase(ALBUMS, "credit");
      expect(albums()?.definition.base).toBe("credit");
      stored(true);
      await settle();
      stored(true);
      bundle.actions.resetContextualQueryDefinition(ALBUMS);
      expect(albums()).toMatchObject({
        name: "records",
        definition: { base: "album" },
        customized: true,
      });
      await settle();
      expect(operations(2)).toEqual([
        expect.objectContaining({
          operation: "update",
          values: { name: "records", query: null },
        }),
      ]);
    });

    it("is reset to the default, deleting the override", async () => {
      stored(false);
      bundle.actions.renameContextualQuery(ALBUMS, "records");
      await settle();
      stored(true);
      bundle.actions.resetContextualQuery(ALBUMS);
      expect(queries()).toEqual([]);
      expect(albums()).toMatchObject({ name: "albums", customized: false });
      await settle();
      expect(operations(1)).toEqual([
        expect.objectContaining({ operation: "delete", where: { id: ALBUMS } }),
      ]);
      // With nothing overridden, there's nothing to reset.
      bundle.actions.resetContextualQuery(ALBUMS);
      await settle();
      expect(dml).toHaveBeenCalledTimes(2);
    });

    it("keeps an override waiting to be made through another device's change", async () => {
      vi.useFakeTimers();
      try {
        bundle.actions.setContextualQuerySection(ALBUMS, "filter", "x");
        // The list read back has no override yet (`runSql` is stubbed empty).
        await bundle.actions.refreshLive("contextual-queries", () => false);
        expect(albums()?.definition.filter.custom).toBe("x");
        stored(false);
        await vi.advanceTimersByTimeAsync(5000);
        expect(operations(0)?.[0]).toMatchObject({ operation: "insert" });
      } finally {
        vi.useRealTimers();
      }
    });

    it("can't be removed", async () => {
      bundle.actions.removeContextualQuery(ALBUMS);
      expect(albums()).toBeDefined();
      await settle();
      expect(dml).not.toHaveBeenCalled();
    });
  });

  it("opens one's records in a tab, with @id written in", () => {
    const id = bundle.actions.addContextualQuery("artist", "Credits", "credit");
    bundle.actions.setContextualQuerySection(id, "filter", "artist:=@id");
    bundle.actions.openContextualQueryTab("nowhere", id, "a1");
    const tab = state().tabs.find((t) => t.name === "Credits");
    expect(tab?.kind).toBe("query");
    const live = tab?.kind === "query" ? tab.live : undefined;
    expect(live?.full).toMatch(/^@id = 'a1'\n#credit\nartist:=@id\n/);
  });
});

describe("exporting results data", () => {
  let bundle: AppStoreBundle;
  let env: ReturnType<typeof fakeEnv>;
  beforeEach(() => {
    env = fakeEnv();
    bundle = createAppStore(env);
    openQueryTab(bundle, "a");
    bundle.actions.setResults(
      "a",
      buildResultFromStringRows([
        ["x", "1"],
        ["y", "2"],
        ["z", "3"],
      ]),
    );
    bundle.actions.openExportData("a");
  });

  const exportData = () => bundle.store.getState().exportData;

  it("opens on all rows and every column, as displayed", () => {
    expect(exportData()).toEqual({
      tabId: "a",
      displayPreset: null,
      rows: "all",
      excludedColumns: [],
      rawColumns: [],
      error: null,
    });
    expect(selectCanExport(bundle.store.getState())).toBe(true);
  });

  it("opens on all rows with one row selected, and the selected rows with several", () => {
    bundle.actions.closeExportData();
    bundle.actions.clickRow("a", 1, { shift: false, ctrl: false });
    bundle.actions.openExportData("a");
    expect(exportData()?.rows).toBe("all");

    bundle.actions.closeExportData();
    bundle.actions.clickRow("a", 2, { shift: false, ctrl: true });
    bundle.actions.openExportData("a");
    expect(exportData()?.rows).toBe("selected");
  });

  it("exports only the columns left in", () => {
    bundle.actions.setExportColumnIncluded(0, false);
    bundle.actions.copyExportData();
    expect(env.writeClipboardText).toHaveBeenCalledWith("1\n2\n3");
  });

  it("checks and unchecks every column at once", () => {
    bundle.actions.setExportColumnIncluded(0, false);
    bundle.actions.setExportAllColumnsIncluded(true);
    expect(exportData()?.excludedColumns).toEqual([]);
    bundle.actions.setExportAllColumnsIncluded(false);
    expect(exportData()?.excludedColumns).toEqual([0, 1]);
  });

  it("has nothing to export with every column left out", () => {
    bundle.actions.setExportAllColumnsIncluded(false);
    expect(selectCanExport(bundle.store.getState())).toBe(false);
  });

  it("copies every row to the clipboard, then closes", async () => {
    bundle.actions.copyExportData();
    expect(env.writeClipboardText).toHaveBeenCalledWith("x\t1\ny\t2\nz\t3");
    await vi.waitFor(() =>
      expect(bundle.store.getState().exportData).toBeNull(),
    );
  });

  it("exports only the selected rows, in display order", () => {
    bundle.actions.clickRow("a", 2, { shift: false, ctrl: false });
    bundle.actions.clickRow("a", 0, { shift: false, ctrl: true });
    bundle.actions.setExportRows("selected");
    bundle.actions.downloadExportData();
    expect(env.saveTextFile).toHaveBeenCalledWith(
      "RadioCrate-export.csv",
      "x\t1\nz\t3",
      "text/csv;charset=utf-8",
    );
  });

  it("has nothing to export from no selected rows", () => {
    bundle.actions.setExportRows("selected");
    expect(selectCanExport(bundle.store.getState())).toBe(false);
  });

  it("stays open when the save dialog is cancelled", async () => {
    vi.mocked(env.saveTextFile).mockResolvedValueOnce(false);
    bundle.actions.downloadExportData();
    await Promise.resolve();
    await Promise.resolve();
    expect(bundle.store.getState().exportData?.error).toBeNull();
  });

  it("shows why a copy failed, and stays open", async () => {
    vi.mocked(env.writeClipboardText).mockRejectedValueOnce(
      new Error("Write permission denied."),
    );
    bundle.actions.copyExportData();
    await vi.waitFor(() =>
      expect(bundle.store.getState().exportData?.error).toBe(
        "Write permission denied.",
      ),
    );
  });
});

describe("remembering the columns an export leaves out", () => {
  let env: ReturnType<typeof fakeEnv>;
  let bundle: AppStoreBundle;
  beforeEach(() => {
    env = fakeEnv();
    bundle = createAppStore(env);
  });

  const ROWS = [
    ["x", "1", "a"],
    ["y", "2", "b"],
  ];

  /** Opens a query tab `id` whose display is `display`, with a result of
   * `columns` columns, and opens the export dialog on it. */
  function openExport(
    id: string,
    display: object,
    columns = 3,
    extra: object = {},
  ): void {
    bundle.actions.openTab({
      id,
      name: id,
      definition: JSON.stringify({ base: "track", display, ...extra }),
    });
    bundle.actions.setResults(
      id,
      buildResultFromStringRows(ROWS.map((row) => row.slice(0, columns))),
    );
    bundle.actions.openExportData(id);
  }

  const exportData = () => bundle.store.getState().exportData;

  it("starts the next export with the same display preset with them left out", () => {
    openExport("a", { preset: "p1" });
    expect(exportData()?.displayPreset).toBe("p1");
    bundle.actions.setExportColumnIncluded(1, false);
    bundle.actions.copyExportData();
    bundle.actions.closeExportData();

    // Another query, over the same preset, in a store after a reload.
    const after = createAppStore(env);
    after.actions.openTab({
      id: "b",
      name: "b",
      definition: JSON.stringify({ base: "track", display: { preset: "p1" } }),
    });
    after.actions.setResults("b", buildResultFromStringRows(ROWS));
    after.actions.openExportData("b");
    expect(after.store.getState().exportData?.excludedColumns).toEqual([1]);
    after.dispose();
  });

  it("remembers them as the export starts, even when it's then cancelled", () => {
    vi.mocked(env.saveTextFile).mockResolvedValueOnce(false);
    openExport("a", { preset: "p1" });
    bundle.actions.setExportColumnIncluded(0, false);
    bundle.actions.downloadExportData();
    bundle.actions.closeExportData();
    bundle.actions.openExportData("a");
    expect(exportData()?.excludedColumns).toEqual([0]);
  });

  it("doesn't carry them to another display preset", () => {
    openExport("a", { preset: "p1" });
    bundle.actions.setExportColumnIncluded(0, false);
    bundle.actions.copyExportData();
    openExport("b", { preset: "p2" });
    expect(exportData()?.excludedColumns).toEqual([]);
  });

  it("forgets them when every column goes in again", () => {
    openExport("a", { preset: "p1" });
    bundle.actions.setExportColumnIncluded(0, false);
    bundle.actions.copyExportData();
    bundle.actions.openExportData("a");
    bundle.actions.setExportAllColumnsIncluded(true);
    bundle.actions.copyExportData();
    expect(env.storage.getItem("exportColumns")).toBeNull();
    bundle.actions.openExportData("a");
    expect(exportData()?.excludedColumns).toEqual([]);
  });

  it("only remembers what's exported, not what's checked and closed", () => {
    openExport("a", { preset: "p1" });
    bundle.actions.setExportColumnIncluded(0, false);
    bundle.actions.closeExportData();
    bundle.actions.openExportData("a");
    expect(exportData()?.excludedColumns).toEqual([]);
  });

  it("sets them aside when the preset lays out a different number of columns", () => {
    openExport("a", { preset: "p1" });
    bundle.actions.setExportColumnIncluded(2, false);
    bundle.actions.copyExportData();
    openExport("b", { preset: "p1" }, 2);
    expect(exportData()?.excludedColumns).toEqual([]);
  });

  it("remembers nothing for custom display conditions or a full query", () => {
    openExport("a", { custom: "title" });
    expect(exportData()?.displayPreset).toBeNull();
    bundle.actions.setExportColumnIncluded(0, false);
    bundle.actions.copyExportData();
    openExport("b", { preset: "p1" }, 3, { full: "#track" });
    expect(exportData()?.displayPreset).toBeNull();
    bundle.actions.setExportColumnIncluded(0, false);
    bundle.actions.copyExportData();
    expect(env.storage.getItem("exportColumns")).toBeNull();
  });

  it("gets by when storage refuses", () => {
    vi.spyOn(env.storage, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(env.storage, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    openExport("a", { preset: "p1" });
    expect(exportData()?.excludedColumns).toEqual([]);
    bundle.actions.setExportColumnIncluded(0, false);
    expect(() => bundle.actions.copyExportData()).not.toThrow();
    expect(env.writeClipboardText).toHaveBeenCalledWith("1\ta\n2\tb");
  });
});

describe("the play queue", () => {
  const TRACKS = { records: [], trackIdColumn: 0 };
  let bundle: AppStoreBundle;
  let player: FakePlayer;

  beforeEach(() => {
    bundle = createAppStore(
      fakeEnv({
        createPlayer: (events) => (player = new FakePlayer(events)),
      }),
    );
    // Two tabs of tracks: "a" lists a1…a5, "b" lists b1…b3.
    for (const [tab, count] of [
      ["a", 5],
      ["b", 3],
    ] as const) {
      openQueryTab(bundle, tab);
      const rows = Array.from({ length: count }, (_, i) => [`${tab}${i + 1}`]);
      bundle.actions.setResults(tab, buildResultFromStringRows(rows), TRACKS);
    }
  });

  const state = () => bundle.store.getState();
  const queued = () => state().queuedTracks.map((track) => track.id);
  const playing = () => {
    const ct = state().currentTrack;
    return ct && [ct.id, ct.sourceTabId, ct.rowIndex];
  };

  it("plays the queued tracks next, then what follows the last of them", () => {
    bundle.actions.playRow("a", 0);
    bundle.actions.queueRows("b", [1], "last");
    expect(player.queue).toEqual(["b2", "b3"]);
    bundle.actions.queueRows("a", [3], "last");
    bundle.actions.queueRows("a", [2], "next");
    expect(queued()).toEqual(["a3", "b2", "a4"]);
    expect(player.queue).toEqual(["a3", "b2", "a4", "a5"]);

    player.end();
    expect(playing()).toEqual(["a3", "a", 2]);
    expect(queued()).toEqual(["b2", "a4"]);
    player.end();
    expect(playing()).toEqual(["b2", "b", 1]);
    // "Previous" goes back up the rows of the tab playback is in now.
    expect(player.history).toEqual(["b1"]);
    player.end();
    expect(playing()).toEqual(["a4", "a", 3]);
    expect(queued()).toEqual([]);
    player.end();
    expect(playing()).toEqual(["a5", "a", 4]);
    player.end();
    expect(state().currentTrack).toBeNull();
  });

  it("moves a track queued again rather than queuing it twice", () => {
    bundle.actions.queueRows("a", [0, 1], "last");
    bundle.actions.queueRows("a", [0], "last");
    expect(queued()).toEqual(["a2", "a1"]);
    bundle.actions.unqueueRows("a", [1]);
    expect(queued()).toEqual(["a1"]);
    bundle.actions.clearQueue();
    expect(queued()).toEqual([]);
  });

  it("toggles a row, or the selection it's part of, as the row says", () => {
    bundle.actions.toggleQueuedRow("a", 2);
    expect(queued()).toEqual(["a3"]);
    // A row outside the selection is toggled alone.
    bundle.actions.clickRow("a", 0, { shift: false, ctrl: false });
    bundle.actions.clickRow("a", 2, { shift: true, ctrl: false });
    bundle.actions.toggleQueuedRow("a", 4);
    expect(queued()).toEqual(["a3", "a5"]);
    // In it, unqueued: the whole selection is queued.
    bundle.actions.toggleQueuedRow("a", 1);
    expect(queued()).toEqual(["a5", "a1", "a2", "a3"]);
    // Queued: the whole selection leaves the queue.
    bundle.actions.toggleQueuedRow("a", 0);
    expect(queued()).toEqual(["a5"]);
    expect([...(state().pages["a"]?.selection?.rows ?? [])]).toEqual([0, 1, 2]);
  });

  it("takes a queued track off the queue when it's played", () => {
    bundle.actions.queueRows("a", [1, 3], "last");
    bundle.actions.playRow("a", 3);
    expect(queued()).toEqual(["a2"]);
    expect(player.queue).toEqual(["a2", "a3", "a4", "a5"]);
  });

  it("follows the queued tracks' rows as their tab's rows change", () => {
    bundle.actions.playRow("b", 0);
    bundle.actions.queueRows("a", [1], "last");
    bundle.actions.setResults(
      "a",
      buildResultFromStringRows([["a9"], ["a1"], ["a8"], ["a2"], ["a7"]]),
      TRACKS,
    );
    expect(state().queuedTracks[0]).toMatchObject({ id: "a2", rowIndex: 3 });
    expect(player.queue).toEqual(["a2", "a7"]);
  });

  it("plays on through what followed a queued track whose tab closed", () => {
    bundle.actions.playRow("b", 0);
    bundle.actions.queueRows("a", [2], "last");
    bundle.actions.closeTab("a");
    expect(state().queuedTracks[0]).toMatchObject({
      id: "a3",
      sourceTabId: null,
      rowIndex: null,
    });
    bundle.actions.unqueueRows("b", [2]); // Any edit: the order is re-read.
    expect(player.queue).toEqual(["a3", "a4", "a5"]);
    player.end();
    player.end();
    expect(playing()).toEqual(["a4", null, null]);
    expect(player.queue).toEqual(["a5"]);
  });

  it("goes back along the rows, then on to the queue", () => {
    bundle.actions.playRow("a", 2);
    bundle.actions.queueRows("b", [0], "last");
    player.skipPrevious();
    expect(playing()).toEqual(["a2", "a", 1]);
    expect(player.queue).toEqual(["b1", "b2", "b3"]);
    player.skipNext();
    expect(playing()).toEqual(["b1", "b", 0]);
  });
});

describe("table settings", () => {
  let bundle: AppStoreBundle;
  beforeEach(() => {
    vi.mocked(metadataTableList).mockClear();
    vi.mocked(metadataTableSetVisible).mockClear();
    vi.mocked(metadataTableSetOrder).mockClear();
    vi.mocked(metadataTableResetOrder).mockClear();
    vi.mocked(metadataTableSetQuerydown).mockClear();
    bundle = createAppStore(fakeEnv());
    bundle.actions.setSchemaJson(FIXTURE_SCHEMA_JSON);
  });
  afterEach(() => bundle.dispose());
  const state = () => bundle.store.getState();
  /** Lets the queued writes reach the mocks. */
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  it("loads rows by table", async () => {
    vi.mocked(metadataTableList).mockResolvedValueOnce([
      {
        schemaName: "main",
        tableName: "role",
        visible: false,
        order: 3,
        defaultTextSearch: null,
        linkedRecordComparison: "name:@x",
        recordPickerSorting: null,
        recordPickerDisplay: null,
      },
    ]);
    await bundle.actions.loadTableSettings();
    expect(state().tableSettings.status).toBe("ready");
    expect(selectTableSettings(state(), "role")).toMatchObject({
      visible: false,
      order: 3,
      linkedRecordComparison: "name:@x",
    });
    expect(selectTableSettings(state(), "track").visible).toBe(true);
  });

  it("hides a table at once, then writes it, and stops showing hidden ones once none are", async () => {
    bundle.actions.setTableHidden("role", true);
    bundle.actions.setShowHiddenTables(true);
    expect(selectTableSettings(state(), "role").visible).toBe(false);
    await settle();
    expect(metadataTableSetVisible).toHaveBeenCalledWith({
      schemaName: "main",
      tableName: "role",
      visible: false,
    });
    bundle.actions.setTableHidden("role", false);
    expect(state().showHiddenTables).toBe(false);
  });

  /** The app's own tables, as the Data structure page lists them. */
  const main = () =>
    state()
      .schema.allTables.map((t) => t.name)
      .filter((name) => !name.startsWith("/"));
  const shown = () =>
    orderTables(main(), (n) => n, selectEffectiveTableSettings(state()));

  it("moves a table, writing the app's order for every table the first time", async () => {
    const before = shown();
    expect(before.slice(0, 3)).toEqual(["track", "artist", "album"]);
    expect(selectTablesArranged(state())).toBe(false);
    expect(bundle.actions.moveTable(main(), "album", undefined, "track")).toBe(
      true,
    );
    // Nothing moves but the table moved.
    expect(shown()).toEqual(["album", "track", "artist", ...before.slice(3)]);
    expect(selectTablesArranged(state())).toBe(true);
    await settle();
    expect(metadataTableSetOrder).toHaveBeenCalledTimes(1);
    const [{ orders }] = vi.mocked(metadataTableSetOrder).mock.calls[0];
    // Every table the app places has its key written.
    expect(orders.map((o) => o.tableName).sort()).toEqual(
      main()
        .filter((name) => selectTableSettings(state(), name).order !== null)
        .sort(),
    );
    expect(bundle.actions.moveTable(main(), "album", undefined, "track")).toBe(
      false,
    );

    // From then on, only the table moved has a key written.
    expect(bundle.actions.moveTable(main(), "track", undefined, "album")).toBe(
      true,
    );
    await settle();
    expect(vi.mocked(metadataTableSetOrder).mock.calls[1][0].orders).toEqual([
      { schemaName: "main", tableName: "track", order: expect.any(Number) },
    ]);
    expect(shown()).toEqual(["track", "album", "artist", ...before.slice(3)]);
  });

  it("resets the arrangement to the app's, keeping hidden tables hidden", async () => {
    const before = shown();
    bundle.actions.setTableHidden("role", true);
    bundle.actions.resetTableArrangement();
    await settle();
    // Nothing arranged, nothing to reset.
    expect(metadataTableResetOrder).not.toHaveBeenCalled();

    bundle.actions.moveTable(main(), "album", undefined, "track");
    bundle.actions.resetTableArrangement();
    expect(shown()).toEqual(before);
    expect(selectTablesArranged(state())).toBe(false);
    // The rows that held only a key are gone; the hidden table's stays.
    expect(Object.keys(state().tableSettings.data)).toEqual(["role"]);
    expect(selectTableSettings(state(), "role").visible).toBe(false);
    await settle();
    expect(metadataTableResetOrder).toHaveBeenCalledTimes(1);
  });

  it("forgets a row that overrides nothing", () => {
    bundle.actions.setTableHidden("role", true);
    bundle.actions.setTableHidden("role", false);
    expect(state().tableSettings.data).toEqual({});
  });

  describe("Querydown settings", () => {
    const IDLE = 5000;
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("show at once, and write the last of a burst once the app goes quiet", async () => {
      const { setTableQuerydown } = bundle.actions;
      setTableQuerydown("track", "defaultTextSearch", "title:");
      setTableQuerydown("track", "defaultTextSearch", "title:@x");
      expect(
        selectTableQuerydownOverride(state(), "track", "defaultTextSearch"),
      ).toBe("title:@x");
      await vi.advanceTimersByTimeAsync(IDLE - 1);
      expect(metadataTableSetQuerydown).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(metadataTableSetQuerydown).toHaveBeenCalledTimes(1);
      expect(metadataTableSetQuerydown).toHaveBeenCalledWith({
        schemaName: "main",
        tableName: "track",
        setting: "defaultTextSearch",
        text: "title:@x",
      });
    });

    it("go into the prelude at once, ahead of the user's", () => {
      bundle.actions.setTableQuerydown(
        "album",
        "linkedRecordComparison",
        "year:@x",
      );
      bundle.actions.saveSetting("querydown_prelude", "@mine = 3");
      const prelude = selectPrelude(state()).text;
      expect(prelude).toContain(
        "#album.__querydown_linked_record_comparison:@x = year:@x",
      );
      expect(prelude.endsWith("\n@mine = 3")).toBe(true);
      // The same prelude, for as long as nothing it's built from changes.
      expect(selectPrelude(state())).toBe(selectPrelude(state()));
    });

    it("restore the default straight away, ahead of any edit held back", async () => {
      const { setTableQuerydown } = bundle.actions;
      setTableQuerydown("track", "recordPickerDisplay", "$title");
      setTableQuerydown("track", "recordPickerDisplay", null);
      await vi.advanceTimersByTimeAsync(0);
      expect(metadataTableSetQuerydown).toHaveBeenCalledTimes(1);
      expect(metadataTableSetQuerydown).toHaveBeenCalledWith({
        schemaName: "main",
        tableName: "track",
        setting: "recordPickerDisplay",
        text: null,
      });
    });

    it("send what's held back when the user leaves the editor", async () => {
      bundle.actions.setTableQuerydown("track", "recordPickerSorting", "");
      bundle.actions.flushTableQuerydown("track", "recordPickerSorting");
      await vi.advanceTimersByTimeAsync(0);
      expect(metadataTableSetQuerydown).toHaveBeenCalledWith({
        schemaName: "main",
        tableName: "track",
        setting: "recordPickerSorting",
        text: "",
      });
    });

    it("keep an edit held back through a reload", async () => {
      bundle.actions.setTableQuerydown("track", "defaultTextSearch", "a:@x");
      vi.mocked(metadataTableList).mockResolvedValueOnce([]);
      await bundle.actions.loadTableSettings();
      expect(
        selectTableQuerydownOverride(state(), "track", "defaultTextSearch"),
      ).toBe("a:@x");
    });
  });

  it("opens the Data structure page on a setting", () => {
    bundle.actions.openStructureTab({
      table: "track",
      setting: "defaultTextSearch",
    });
    const path = tableSettingPath("track", "defaultTextSearch");
    for (const item of path) {
      expect(state().structure.expanded[item]).toBe(true);
    }
    expect(state().structure.reveal).toBe(path[path.length - 1]);
  });
});

describe("computed columns", () => {
  let bundle: AppStoreBundle;
  beforeEach(() => {
    vi.mocked(metadataComputedColumnList).mockClear();
    vi.mocked(metadataComputedColumnSet).mockClear();
    vi.mocked(metadataComputedColumnRename).mockClear();
    vi.mocked(metadataComputedColumnDelete).mockClear();
    vi.mocked(metadataFieldSetOrder).mockClear();
    vi.mocked(metadataFieldSetVisible).mockClear();
    bundle = createAppStore(fakeEnv());
    bundle.actions.setSchemaJson(FIXTURE_SCHEMA_JSON);
  });
  afterEach(() => bundle.dispose());
  const state = () => bundle.store.getState();
  const rows = () => state().computedColumns.data;
  /** Lets the queued writes reach the mocks. */
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  const field = (name: string): FieldRef => ({ computedColumn: name });

  it("loads the user's rows", async () => {
    vi.mocked(metadataComputedColumnList).mockResolvedValueOnce([
      {
        schemaName: "main",
        tableName: "album",
        name: "decade",
        expression: "year / 10",
      },
    ]);
    await bundle.actions.loadComputedColumns();
    expect(state().computedColumns.status).toBe("ready");
    expect(selectComputedExpression(state(), "album", "decade")).toBe(
      "year / 10",
    );
    // One of the app's own, untouched, has no row.
    expect(selectComputedExpression(state(), "track", "year")).toBeUndefined();
  });

  it("defines the app's own in the prelude with nothing loaded at all", () => {
    const prelude = selectPrelude(state()).text;
    expect(prelude).toContain("#track.last_play = #play.timestamp%max");
    expect(prelude).toContain("#track.artist:@x = ++#artist{name:@x}");
    // No prelude of the user's, and none of the app's beyond what it builds.
    expect(SETTINGS.querydown_prelude.default).toBe("");
  });

  it("adds one, named to be legal and free, and places its field last", async () => {
    const name = bundle.actions.addComputedColumn("album", "release decade");
    expect(name).toBe("release_decade");
    expect(rows()).toEqual([
      {
        schemaName: "main",
        tableName: "album",
        name: "release_decade",
        expression: "",
      },
    ]);
    const placed = orderFields(
      defaultFields(
        state().schema.tables,
        "album",
        state().computedColumns.data,
        [],
      ),
      selectTableMetadata(state(), "album"),
    ).map(fieldRef);
    expect(placed.at(-1)).toEqual({ computedColumn: name });
    // A second of the same name, and one named as a column is, are numbered.
    expect(bundle.actions.addComputedColumn("album", "release decade")).toBe(
      "release_decade_2",
    );
    expect(bundle.actions.addComputedColumn("album", "Title")).toBe("Title_2");
    // As is one named as one of the app's own.
    expect(bundle.actions.addComputedColumn("track", "year")).toBe("year_2");

    await settle();
    expect(metadataComputedColumnSet).toHaveBeenCalledWith({
      schemaName: "main",
      tableName: "album",
      name: "release_decade",
      expression: "",
    });
    // Its order goes out once the column it's about exists.
    await settle();
    expect(metadataFieldSetOrder).toHaveBeenCalled();
    const [column] = vi.mocked(metadataComputedColumnSet).mock
      .invocationCallOrder;
    const [order] = vi.mocked(metadataFieldSetOrder).mock.invocationCallOrder;
    expect(column).toBeLessThan(order!);
  });

  it("defines one in the prelude once it has an expression", () => {
    const name = bundle.actions.addComputedColumn("album", "decade");
    expect(selectPrelude(state()).text).not.toContain("#album.decade");
    bundle.actions.setComputedColumnExpression("album", name, "year / 10");
    expect(selectPrelude(state()).text).toContain("#album.decade = year / 10");
    // The same prelude, for as long as nothing it's built from changes.
    expect(selectPrelude(state())).toBe(selectPrelude(state()));
  });

  describe("an expression", () => {
    const IDLE = 5000;
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it("shows at once, and the last of a burst is written once the app goes quiet", async () => {
      const { setComputedColumnExpression } = bundle.actions;
      bundle.actions.addComputedColumn("album", "decade");
      await vi.advanceTimersByTimeAsync(0);
      vi.mocked(metadataComputedColumnSet).mockClear();
      setComputedColumnExpression("album", "decade", "year /");
      setComputedColumnExpression("album", "decade", "year / 10");
      expect(selectComputedExpression(state(), "album", "decade")).toBe(
        "year / 10",
      );
      await vi.advanceTimersByTimeAsync(IDLE - 1);
      expect(metadataComputedColumnSet).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(metadataComputedColumnSet).toHaveBeenCalledTimes(1);
      expect(metadataComputedColumnSet).toHaveBeenCalledWith({
        schemaName: "main",
        tableName: "album",
        name: "decade",
        expression: "year / 10",
      });
    });

    it("of the user's stands in for the app's own, until it's reset", async () => {
      const { setComputedColumnExpression } = bundle.actions;
      setComputedColumnExpression("track", "year", "album.year + 1");
      expect(rows()).toEqual([
        {
          schemaName: "main",
          tableName: "track",
          name: "year",
          expression: "album.year + 1",
        },
      ]);
      expect(selectPrelude(state()).text).toContain(
        "#track.year = album.year + 1",
      );
      // Reset goes straight out, ahead of the edit held back.
      setComputedColumnExpression("track", "year", null);
      expect(selectPrelude(state()).text).toContain(
        "#track.year = album.year\n",
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(metadataComputedColumnSet).toHaveBeenCalledTimes(1);
      expect(metadataComputedColumnSet).toHaveBeenCalledWith({
        schemaName: "main",
        tableName: "track",
        name: "year",
        expression: null,
      });
    });

    it("of the app's own has nothing to reset before it's customized", async () => {
      bundle.actions.setComputedColumnExpression("track", "year", null);
      expect(rows()).toEqual([]);
      await vi.advanceTimersByTimeAsync(IDLE);
      expect(metadataComputedColumnSet).not.toHaveBeenCalled();
    });

    it("is sent when the user leaves its editor", async () => {
      bundle.actions.setComputedColumnExpression("track", "year", "1999");
      bundle.actions.flushComputedColumn("track", "year");
      await vi.advanceTimersByTimeAsync(0);
      expect(metadataComputedColumnSet).toHaveBeenCalledWith({
        schemaName: "main",
        tableName: "track",
        name: "year",
        expression: "1999",
      });
    });

    it("held back is kept through a reload", async () => {
      bundle.actions.addComputedColumn("album", "decade");
      await vi.advanceTimersByTimeAsync(0);
      vi.mocked(metadataComputedColumnSet).mockClear();
      bundle.actions.setComputedColumnExpression("album", "decade", "year");
      vi.mocked(metadataComputedColumnList).mockResolvedValueOnce([
        {
          schemaName: "main",
          tableName: "album",
          name: "decade",
          expression: "",
        },
      ]);
      await bundle.actions.loadComputedColumns();
      expect(selectComputedExpression(state(), "album", "decade")).toBe("year");
    });
  });

  it("opens the Data structure page on one, hidden or not", () => {
    bundle.actions.setFieldHidden("track", field("year"), true);
    bundle.actions.openStructureTab({ table: "track", computedColumn: "year" });
    const path = computedColumnPath("track", "year");
    for (const item of path) {
      expect(state().structure.expanded[item]).toBe(true);
    }
    expect(state().structure.reveal).toBe(path[path.length - 1]);
    expect(state().showHiddenFields).toBe(true);
  });
});

describe("custom comparisons", () => {
  let bundle: AppStoreBundle;
  beforeEach(() => {
    vi.mocked(metadataCustomComparisonList).mockClear();
    vi.mocked(metadataCustomComparisonSet).mockClear();
    vi.mocked(metadataCustomComparisonRename).mockClear();
    vi.mocked(metadataCustomComparisonDelete).mockClear();
    bundle = createAppStore(fakeEnv());
    bundle.actions.setSchemaJson(FIXTURE_SCHEMA_JSON);
  });
  afterEach(() => bundle.dispose());
  const state = () => bundle.store.getState();
  /** Lets the queued writes reach the mocks. */
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  it("loads the user's rows", async () => {
    vi.mocked(metadataCustomComparisonList).mockResolvedValueOnce([
      {
        schemaName: "main",
        tableName: "album",
        name: "label",
        expression: "title:@x",
      },
    ]);
    await bundle.actions.loadCustomComparisons();
    expect(state().customComparisons.status).toBe("ready");
    expect(selectComparisonExpression(state(), "album", "label")).toBe(
      "title:@x",
    );
    expect(
      selectComparisonExpression(state(), "track", "artist"),
    ).toBeUndefined();
  });

  it("adds one, named to be legal and free, defined once it has a condition", async () => {
    const name = bundle.actions.addCustomComparison("album", "by label");
    expect(name).toBe("by_label");
    expect(bundle.actions.addCustomComparison("track", "artist")).toBe(
      "artist_2",
    );
    expect(selectPrelude(state()).text).not.toContain("#album.by_label");
    bundle.actions.setCustomComparisonExpression("album", name, "title:@x");
    expect(selectPrelude(state()).text).toContain(
      "#album.by_label:@x = title:@x",
    );
    await settle();
    expect(metadataCustomComparisonSet).toHaveBeenCalledWith({
      schemaName: "main",
      tableName: "album",
      name: "by_label",
      expression: "",
    });
    bundle.actions.flushCustomComparison("album", name);
    await settle();
    expect(metadataCustomComparisonSet).toHaveBeenLastCalledWith({
      schemaName: "main",
      tableName: "album",
      name: "by_label",
      expression: "title:@x",
    });
  });

  it("customizes one of the app's own, and resets it", async () => {
    bundle.actions.setCustomComparisonExpression(
      "track",
      "artist",
      "++#artist{name:=@x}",
    );
    expect(selectPrelude(state()).text).toContain(
      "#track.artist:@x = ++#artist{name:=@x}",
    );
    bundle.actions.setCustomComparisonExpression("track", "artist", null);
    expect(selectPrelude(state()).text).toContain(
      "#track.artist:@x = ++#artist{name:@x}",
    );
    await settle();
    expect(metadataCustomComparisonSet).toHaveBeenLastCalledWith({
      schemaName: "main",
      tableName: "track",
      name: "artist",
      expression: null,
    });
  });

  it("opens the Data structure page at one from a problem in it", () => {
    bundle.actions.openStructureTab({ table: "track", comparison: "artist" });
    const path = comparisonPath("track", "artist");
    for (const item of path) {
      expect(state().structure.expanded[item]).toBe(true);
    }
    expect(state().structure.reveal).toBe(path.at(-1));
  });
});

describe("openTableRecords", () => {
  it("opens every record of the table beside the active tab, with none of its default filters", async () => {
    const bundle = createAppStore(fakeEnv());
    await bundle.actions.loadPresets();
    bundle.actions.newQueryTab();
    const first = bundle.store.getState().activeTabId;
    bundle.actions.openTableRecords("album");
    const s = bundle.store.getState();
    expect(s.tabs.findIndex((t) => t.id === s.activeTabId)).toBe(
      s.tabs.findIndex((t) => t.id === first) + 1,
    );
    const tab = selectQueryTab(s, s.activeTabId!);
    expect(tab?.live.base).toBe("album");
    expect(tab?.live.filter).toEqual({ custom: "", presets: [] });
    expect(tab?.name).toBe("albums");
    expect(tab?.pristine).toBeUndefined();
    bundle.dispose();
  });
});
