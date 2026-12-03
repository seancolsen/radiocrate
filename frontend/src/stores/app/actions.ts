import * as arrow from "apache-arrow";
import { castDraft, current as snapshot, produce, type Draft } from "immer";
import { shallow } from "zustand/vanilla/shallow";
import {
  ddl,
  dml,
  folderAdd,
  folderDelete,
  folderList,
  folderRename,
  presetAdd,
  presetBuiltInDefaultList,
  presetBuiltInDefaultSet,
  presetDelete,
  presetList,
  presetUpdate,
  queryAdd,
  sourceArrange,
  queryDelete,
  sourceList,
  sourceRecordPlay,
  sourceRename,
  sourceUpdateDefinition,
  collectionRescan,
  tableSummarize,
  settingDelete,
  settingList,
  settingSet,
  metadataComputedColumnList,
  metadataComputedColumnSet,
  metadataCustomComparisonList,
  metadataCustomComparisonSet,
  metadataFieldList,
  metadataFieldResetOrder,
  metadataFieldSetDisplay,
  metadataFieldSetOrder,
  metadataFieldSetSorting,
  metadataFieldSetVisible,
  metadataTableList,
  collectionLeftoverFolders,
  albumFindCover,
  metadataTableResetOrder,
  metadataTableSetOrder,
  metadataTableSetQuerydown,
  metadataTableSetVisible,
  type BuiltInPresetDefault,
  type ComputedColumnRow,
  type CustomComparisonRow,
  type DdlOperation,
  type DdlRewrite,
  type FieldMetadataRow,
  type FieldOrder,
  type FieldRef,
  type LeftoverFolder,
  type DmlOperation,
  type DmlResult,
  type Placement,
  type Preset,
  type Source,
  type SourceFolder,
  type SourceKind,
  type TableMetadataRow,
  type Topic,
} from "api-client";
import { IdleQueue } from "../../api/idleQueue";
import {
  fetchMaxPosition,
  fetchPlaylistEntries,
  sendPlaylistWrites,
} from "../../api/playlist";
import { WriteQueue } from "../../api/writeQueue";
import { runSql, runSqlScalar } from "../../api/query";
import { loadPlanRows, loadSqlRows } from "../../api/deletePlan";
import type { RecordKey } from "../../query/recordForm";
import {
  createDeletePlanner,
  type ChoiceKind,
  type DeletePlan,
  type DeletePlanner,
} from "../../record/deletePlan";
import { audioFileCount, audioFileIds } from "../../record/audioFiles";
import {
  albumsToIgnore,
  canIgnore,
  ignoreOperations,
  ignoreSpare,
  loadIgnoreInfo,
  type AlbumToIgnore,
  type IgnoreInfo,
} from "../../record/ignoreAlbum";
import { nowUtcText } from "../../query/timestamps";
import {
  builtInDefaults,
  isBuiltInPresetId,
  withBuiltInPresets,
} from "../../query/builtIns/presets";
import {
  fetchTrackMetadata,
  fetchTrackRatingId,
  playInsert,
  ratingUpdates,
} from "../../api/track";
import { fetchAlbumSummaries } from "../../api/album";
import type {
  AudioQualityPref,
  LoadedRange,
  Player,
  TrackStep,
} from "../../audio/engine";
import {
  MAX_LOG_ENTRIES,
  describeError,
  formatLog,
  saveLogEntries,
  saveLogging,
  type LogEntry,
  type Logger,
  type LogSource,
} from "../../log/log";
import {
  CURRENT_SCHEMA,
  INTROSPECTION_SQL,
  parseRelationships,
  parseSchemaTables,
  qualifiedTableName,
  readSchemaTables,
  rowTable,
  tableRef,
} from "../../query/schema";
import { compilePlaylist, compileSavedQuery } from "../../query/compile";
import { compileErrorReason, runRecordQuery } from "../../query/recordData";
import {
  countFromRows,
  countQuery,
  hitsFromRows,
  kindsIn,
  offersQuerydown,
  searchesFor,
  searchFilter,
  searchPageSize,
  searchQuery,
  searchTabFilter,
  searchTabName,
  underSearchDefinitions,
  SEARCH_KINDS,
  type SearchHit,
  type SearchKind,
  type SearchScope,
} from "../../query/globalSearch";
import {
  descriptorQuery,
  recordDescriptor,
  relatedRecordsTabName,
  textColumns,
} from "../../query/tabNames";
import {
  overridesFromEntries,
  settingCompiles,
  settingValue,
  withSetting,
} from "../../state/settings";
import { deepEqual, keepIfEqual } from "../../state/deepEqual";
import type { SettingKey } from "../../state/settings";
import {
  checkpoint as checkpointHistory,
  EMPTY_HISTORY,
  pushStep,
  stepBack,
  stepForward,
  stepToUndo,
  stepToRedo,
  type UndoHistory,
  type UndoStep,
} from "../../state/undoHistory";
import { dequeue, enqueue, type QueuePlace } from "../../state/playQueue";
import { newUuid } from "../../state/uuid";
import { createTimelineActions, type TimelineActions } from "./timeline";
import { createOnboardingActions, type OnboardingActions } from "./onboarding";
import {
  addEntriesWrites,
  createPlaylistWrites,
  deletePlaylistWrites,
  moveAfter,
  rearrangeMoves,
  removeEntriesWrites,
  duplicateEntries,
  renumberMoves,
  rowEntry,
  rowRearrangement,
  sequentialPositions,
  setPositionsWrites,
  type EntryWrites,
  type PlaylistEntry,
  type RowEntry,
  type RowRearrangement,
} from "../../query/playlistEntries";
import {
  isQueryDefinition,
  newPlaylistDefinition,
  pageDefinitionToStored,
  pageDefsEqual,
  playlistDefinitionFromQuery,
  playlistDefinitionFromStored,
  playlistDefinitionToStored,
  type PageDefinition,
  type PlaylistDefinition,
  type Sections,
} from "../../query/playlist";
import {
  asSection,
  cloneDefinition,
  definitionForBase,
  definitionFromStored,
  definitionToStored,
  defsEqual,
  emptyDefinition,
  filterStrategyOf,
  hasSingleDefault,
  inlinedFilter,
  playlistOrderContent,
  presetSectionIn,
  rebasedDefinition,
  shuffleContent,
  toFullQuery,
  usesPreset,
  withoutPresets,
  type QueryDefinition,
  type Section,
  type SectionContent,
} from "../../query/definition";
import {
  convertFilterText,
  type FilterStrategy,
} from "../../query/filterStrategy";
import {
  comparisonItemId,
  comparisonPath,
  computedColumnPath,
  defaultFields,
  PRELUDE_ITEM,
  presetItemId,
  presetSectionPath,
  structureFieldId,
  tableSettingPath,
} from "../../query/structure";
import {
  createPlanCache,
  pagesToCheck,
  planStructureChange,
  type PlanCache,
  warmPlanCache,
} from "../../query/structureChange/plan";
import { nothingAffected } from "../../query/structureChange/text";
import type {
  Codemodder,
  StructureChange,
  StructurePlan,
  StructureWorld,
} from "../../query/structureChange/types";
import {
  DIAGNOSTIC_SETTLE_MS,
  nextShown,
  shownProblem,
  toDiagnostic,
  type QueryDiagnostic,
} from "../../query/diagnostics";
import {
  analyzerFor,
  querydownLoaded,
  querydownReady,
} from "../../query/querydown";
import {
  fetchMostCommonRatingId,
  fetchRatings,
  stepRating,
  type Rating,
} from "../../query/ratings";
import { nounFor } from "../../query/entityNames";
import { deletedToast } from "../../record/deleteText";
import {
  artistAlbumsFilter,
  artistTracksFilter,
} from "../../query/relatedRecords";
import { childRecordsTabQuery, embedSpec } from "../../query/embeddedRecord";
import {
  recordAction,
  searchActions,
  type RecordActionId,
} from "../../record/actions";
import {
  openNavigationFor,
  type RecordNavigationId,
} from "../../query/recordNavigation";
import {
  buildFormFields,
  fieldRef,
  type RecordQuery,
} from "../../query/recordForm";
import {
  availableComputedName,
  findComputedRow,
  takenComputedNames,
  withComputedExpression,
} from "../../query/computedColumns";
import {
  availableComparisonName,
  findComparisonRow,
  takenComparisonNames,
  withComparisonExpression,
} from "../../query/customComparisons";
import {
  contextTabDefinition,
  DEFAULT_CONTEXTUAL_QUERY_NAME,
  seedDefinition,
  withSectionText,
  type ContextualQuery,
  type ContextualQueryRow,
} from "../../query/contextualQuery";
import {
  builtInContextualQuery,
  normalizedOverride,
} from "../../query/builtIns/contextualQueries";
import {
  deleteContextualQuery,
  fetchContextualQueries,
  insertContextualQuery,
  putContextualQueryOverride,
  renameContextualQuery as writeContextualQueryName,
  writeContextualQueryDefinition,
} from "../../api/contextualQuery";
import {
  anyFieldHidden,
  appendFieldOrders,
  emptyFieldOverride,
  fieldMoveOrders,
  fieldRefKey,
  groupFieldMetadata,
  isArranged,
  isFieldHidden,
  materializeFieldOrders,
  overridesNothing,
  renameComputedField,
  withoutField,
  type EmbedSection,
  type FieldOverride,
  type OverridesByTable,
} from "../../query/fieldMetadata";
import { builtInField } from "../../query/builtIns/fields";
import {
  anyTableHidden,
  defaultTableSettings,
  groupTableSettings,
  materializeTableOrders,
  QUERYDOWN_SETTINGS,
  tableMoveOrders,
  tableOverridesNothing,
  tablesArranged,
  type PreludeSetting,
  type QuerydownSetting,
  type TableSettings,
  type TableSettingsByTable,
} from "../../query/tableSettings";
import {
  analyzeColumnSources,
  recordKeyColumns,
  trackIdColumn,
  type ColumnSources,
  type LineageMapping,
} from "../../query/lineage";
import {
  attachmentColumns,
  hasAttachmentFields,
} from "../../query/attachments";
import {
  buildResultFromArrow,
  reannotateResult,
  type QueryResult,
} from "../../query/result";
import { runRowDml } from "../../query/rowDml";
import type { FindOptions } from "../../record/findReplace";
import {
  applyPlacements,
  buildTree,
  subtreeIds,
  movePlacements,
  storedPositions,
  topPosition,
  type DropTarget,
  type TreeItemRef,
} from "../../query/explorerTree";
import {
  exportColumnsKey,
  rememberedExclusions,
} from "../../query/exportColumns";
import type { AppEnv } from "../env";
import { tableTopics } from "../liveUpdates";
import { applyThemeToDocument, watchSystemTheme } from "./theme";
import {
  clampExplorerWidth,
  clampRecordSidebarWidth,
  persistAudioQuality,
  persistDeleteAudioFiles,
  persistDeleteChoices,
  persistDeleteFolders,
  persistExportColumns,
  persistFindOptions,
  persistExpandedFolders,
  persistExplorerWidth,
  persistRecordSidebarWidth,
  persistSearchScope,
  persistSidebar,
  persistStructureExpanded,
  persistTabs,
  persistTheme,
  storedDeleteAudioFiles,
  storedDeleteChoices,
  storedDeleteFolders,
  storedExportColumns,
} from "./persistence";
import {
  selectEffectivePresets,
  selectPresetsReady,
  selectPreset,
  selectCanConvertToPlaylist,
  selectExportText,
  selectCanRedo,
  selectCanWriteFromRows,
  selectFilterApplied,
  selectIsUnsaved,
  selectIsPersisted,
  selectIsPristine,
  selectIsWriting,
  selectLocateRow,
  selectQueueAround,
  selectRowNear,
  selectTrackIdsOfRows,
  selectPageBase,
  selectPageTab,
  selectPrelude,
  selectPreludeText,
  selectUserPrelude,
  selectNewRecordTable,
  selectQueryTab,
  selectRowContext,
  selectRowForRecord,
  selectRowRecords,
  selectRowSelection,
  selectSortApplied,
  selectTab,
  selectResultBase,
  selectTableMetadata,
  selectEffectiveFieldMetadata,
  selectEffectiveTableSettings,
  selectContextualQuery,
  selectContextualQueryRow,
  selectEffectiveContextualQueries,
  selectTrackIdAt,
  selectGlobalSearchHits,
  isNewRecord,
  sameRecord,
} from "./selectors";
import {
  EMPTY_SELECTION,
  LOG_TAB_ID,
  LOG_TAB_NAME,
  SHORTCUTS_TAB_ID,
  SHORTCUTS_TAB_NAME,
  STRUCTURE_TAB_ID,
  STRUCTURE_TAB_NAME,
  emptyPage,
  emptySearchSections,
  reconcileTabHistory,
  type AppState,
  type GlobalSearch,
  type CoverSearchAlbum,
  coverSearchAlbums,
  type CurrentTrack,
  type ExportRows,
  type QueuedTrack,
  type TrackAnchor,
  type PageTab,
  type PresetFields,
  type PresetSave,
  type QueryTab,
  type RecordEditorEntry,
  type RecordRef,
  type RenamePlace,
  type SchemaDialog,
  type ThemePref,
} from "./state";
import { renameExpandedTable } from "../../query/ddl";
import {
  allRows,
  clearedSelection,
  clickedSelection,
  rangedSelection,
  singleRow,
  someRows,
  steppedSelection,
  trimmedSelection,
} from "./rowSelection";
import type { AppVanillaStore } from "./vanillaStore";

/** The tracks in `s` picked from rows of tab `tabId`: the playing track,
 * and the queued ones. Writable through when `s` is a draft. */
function tracksFrom(
  s: { currentTrack: TrackAnchor | null; queuedTracks: readonly TrackAnchor[] },
  tabId: string,
): TrackAnchor[] {
  return [s.currentTrack, ...s.queuedTracks].filter(
    (track): track is TrackAnchor => track?.sourceTabId === tabId,
  );
}

/** Whether every one of `items` is defined, narrowing them to say so. */
function allDefined<T>(items: (T | undefined)[]): items is T[] {
  return items.every((item) => item !== undefined);
}

/** Whether two lists of loaded ranges are the same. */
function sameRanges(
  a: readonly LoadedRange[],
  b: readonly LoadedRange[],
): boolean {
  return (
    a.length === b.length &&
    a.every(([start, end], i) => start === b[i]![0] && end === b[i]![1])
  );
}

function nowEpoch(): number {
  return Math.floor(Date.now() / 1000);
}

/** Local wall-clock formatted `YYYY-MM-DD HH:MM` — the default name for a newly
 * created query. */
function nowName(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

/** A one-row `List<Utf8>` vector holding `items` — `setResultRow`'s (dev/test
 * seam) way of patching a list column. Built explicitly rather than through
 * `arrow.vectorFromArray`'s own list inference, which throws for a single-row
 * `Utf8` list: its dictionary-encoded child type fails its own
 * self-comparison (`compareTypes` on two independently-constructed
 * `Dictionary`s). */
function oneRowListVector(items: readonly string[]): arrow.Vector {
  const type = new arrow.List(
    arrow.Field.new({ name: "item", type: new arrow.Utf8(), nullable: true }),
  );
  const b = arrow.makeBuilder({ type, nullValues: [null] });
  b.append(items as unknown as arrow.Vector<arrow.Utf8>);
  return b.finish().toVector();
}

/** Trailing debounce applied to the query re-run that follows a text edit in
 * the builder, so a run fires once the user pauses rather than on every
 * keystroke. */
const RUN_DEBOUNCE_MS = 300;

/** How long typing into the global search settles before it searches: long
 * enough that a word typed at speed is one search rather than five, short
 * enough to feel live (the record picker's, too). */
const SEARCH_DEBOUNCE_MS = 180;

/** How long the app has to have been idle — no request to the backend, and no
 * edit to a query or preset — before a saved query's or preset's edits are
 * written (see `api/idleQueue.ts`). */
const AUTOSAVE_IDLE_MS = 5000;

/** RPC methods whose failures never reach the error bar. `app.version` is the
 * update controller's background poll, which handles its own failures: a server
 * that's briefly unreachable shouldn't raise a bar. `ddl` is refused for
 * reasons the user can act on, which the dialog that asked for the change shows
 * beside what they'd change (`runDdl`). `album.find_cover` fails for one album
 * at a time, which the "Find cover art" dialog shows beside the album. The
 * onboarding page's calls say what went wrong on the page itself, which has no
 * error bar: `app.collection` falls back to the app, and the scan's start and
 * progress show their failure where the progress would be. */
const UNREPORTED_METHODS: ReadonlySet<string> = new Set([
  "app.version",
  "ddl",
  "album.find_cover",
  "app.collection",
  "collection.scan",
  "collection.scan_progress",
]);

/** Every write method the app store exposes. Reads live in `selectors.ts`
 * instead (state management rule 1): actions are stable references, so a
 * component can put them in an effect's dependency array without churn. */
/** A step of writes to a playlist's entries, as {@link AppActions.writeStep}'s
 * caller works it out: the writes, and an edit of the page's working definition
 * that's part of the same step ("Remove these tracks" clears the filter). The
 * edit is applied to the definition as it stands when the writes land. */
export interface PreparedStep {
  writes: EntryWrites;
  edit?: (def: Sections) => void;
  /** Called once the writes have landed, before the page reloads: what the
   * reload should know about them (a removal names the row to select after
   * it). Not called for a step whose writes failed. */
  landed?: () => void;
}

export interface AppActions extends TimelineActions, OnboardingActions {
  // Boot loads. `createStores()` runs these once; unit tests call them
  // directly.
  loadSources: () => Promise<void>;
  loadPresets: () => Promise<void>;
  loadSchema: () => Promise<void>;
  loadSettings: () => Promise<void>;
  /** Loads what the user has customized about each table's record editor fields. */
  loadFieldMetadata: () => Promise<void>;
  /** Hides a table's field from every record editor, or un-hides it. Shows at
   * once; the write follows. */
  setFieldHidden: (table: string, field: FieldRef, hidden: boolean) => void;
  /** Moves a table's field between the two fields shown just above and just
   * below where it was dropped (`undefined` at an edge), writing as few sort keys
   * as it can (`fieldMoveOrders`). Shows at once; the write follows. Returns
   * whether the field moved. */
  moveField: (
    table: string,
    field: FieldRef,
    above: FieldRef | undefined,
    below: FieldRef | undefined,
  ) => boolean;
  /** Puts a table's fields back in the app's order (or the form's default,
   * for those the app doesn't place), setting aside the user's: every field's
   * sort key goes. What's hidden stays hidden. Shows at once; the write
   * follows. */
  resetFieldArrangement: (table: string) => void;
  /** Sets the Querydown behind a part of a field's embedded records, for every
   * record editor; null goes back to the app's (`builtIns/fields.ts`), or where
   * it has none, to what the form generates. Shows at once. The
   * write waits for the app to go quiet, as a query's does — except null, which is
   * the user finishing, not a keystroke, and goes straight out. */
  setFieldQuerydown: (
    table: string,
    field: FieldRef,
    section: EmbedSection,
    text: string | null,
  ) => void;
  /** Sends a write `setFieldQuerydown` is holding back, the user having left its
   * editor. */
  flushFieldQuerydown: (
    table: string,
    field: FieldRef,
    section: EmbedSection,
  ) => void;
  /** Shows the hidden fields in every record editor, or hides them again. */
  setShowHiddenFields: (show: boolean) => void;

  /** Loads what the user has customized about each table as a whole. */
  loadTableSettings: () => Promise<void>;
  /** Hides a table from the app's lists of tables, or un-hides it. Shows at
   * once; the write follows. */
  setTableHidden: (table: string, hidden: boolean) => void;
  /** Moves a table between the two tables shown just above and just below
   * where it was dropped (`undefined` at an edge), writing as few sort keys as
   * it can (`tableMoveOrders`). `tables` is every table the list could show,
   * hidden ones included. The first move on tables the user hasn't arranged
   * writes the app's order for every table too (`materializeTableOrders`).
   * Shows at once; the write follows. Returns whether the table moved. */
  moveTable: (
    tables: readonly string[],
    table: string,
    above: string | undefined,
    below: string | undefined,
  ) => boolean;
  /** Puts the tables back in the app's order (`builtIns/tables.ts`, then by
   * name), setting aside the user's: every table's sort key goes. What's
   * hidden stays hidden. Shows at once; the write follows. */
  resetTableArrangement: () => void;
  /** Sets one of a table's Querydown settings; null goes back to the app's
   * default. Shows at once — a prelude setting in every query compiled from
   * then on. The write waits for the app to go quiet, as a query's does (open
   * pages then run again, under the new prelude) — except null, which is the
   * user finishing, not a keystroke, and goes straight out. */
  setTableQuerydown: (
    table: string,
    setting: QuerydownSetting,
    text: string | null,
  ) => void;
  /** Sends a write `setTableQuerydown` is holding back, the user having left
   * its editor. */
  flushTableQuerydown: (table: string, setting: QuerydownSetting) => void;
  /** Lists the hidden tables on the Data structure page, or stops. */
  setShowHiddenTables: (show: boolean) => void;

  /** Loads the user's side of every table's computed columns. */
  loadComputedColumns: () => Promise<void>;
  /** Defines a computed column for `table`, with no expression yet, at the end
   * of the table's fields. It's named for what the user `typed`, made into a
   * name a query can say and one nothing else on the table has
   * (`availableComputedName`): the name it got is what's returned. */
  addComputedColumn: (table: string, typed: string) => string;
  /** Sets what a computed column computes. For one of the app's own, this is
   * the user's expression in place of the app's, and null goes back to the
   * app's. Shows at once, in every query compiled from then on; the write waits
   * for the app to go quiet, as a table's Querydown setting's does — except
   * null, which goes straight out. */
  setComputedColumnExpression: (
    table: string,
    name: string,
    expression: string | null,
  ) => void;
  /** Sends a write `setComputedColumnExpression` is holding back, the user
   * having left its editor. */
  flushComputedColumn: (table: string, name: string) => void;

  /** Loads the user's side of every table's custom comparisons. */
  loadCustomComparisons: () => Promise<void>;
  /** Defines a custom comparison on `table`, with no condition yet. It's named
   * for what the user `typed`, made into a name a filter can say and one no
   * other comparison on the table has (`availableComparisonName`): the name it
   * got is what's returned. */
  addCustomComparison: (table: string, typed: string) => string;
  /** Sets a custom comparison's condition. For one of the app's own, this is
   * the user's condition in place of the app's, and null goes back to the
   * app's. Shows at once; the write waits for the app to go quiet — except
   * null, which goes straight out. */
  setCustomComparisonExpression: (
    table: string,
    name: string,
    expression: string | null,
  ) => void;
  /** Sends a write `setCustomComparisonExpression` is holding back, the user
   * having left its editor. */
  flushCustomComparison: (table: string, name: string) => void;

  /** Loads every table's contextual queries. */
  loadContextualQueries: () => Promise<void>;
  /** Creates a contextual query named `name` on the records of `table`, listing
   * the records of `base`, and returns its id. It goes at the end of the table's
   * fields. Shows at once; the write follows. */
  addContextualQuery: (table: string, name: string, base: string) => string;
  /** Renames a contextual query — its field's label, in every record editor. A
   * blank name is no name, and leaves it as it was. One of the app's is
   * renamed by the user's override of it. */
  renameContextualQuery: (id: string, name: string) => void;
  /** Sets one section of a contextual query's Querydown. Shows at once — every
   * form showing its records runs it again — and is written once the app goes
   * quiet, as a query's definition is. */
  setContextualQuerySection: (
    id: string,
    section: Section,
    text: string,
  ) => void;
  /** Sends a write `setContextualQuerySection` is holding back, the user having
   * left the query's editor. */
  flushContextualQuery: (id: string) => void;
  /** Makes a contextual query list the records of another table, starting it
   * over as a new one on that table starts (`seedDefinition`): what it had
   * written was about the old table. Shows at once, and is written at once.
   * The same table leaves it as it was. */
  setContextualQueryBase: (id: string, base: string) => void;
  /** Deletes a contextual query, its field going from every record editor.
   * One of the app's can't be: it's left as it is. */
  removeContextualQuery: (id: string) => void;
  /** Takes one of the app's contextual queries back to the app's own, name
   * and query, deleting the user's override of it. Its field's metadata
   * (hidden, placed) is the field's, and stays. */
  resetContextualQuery: (id: string) => void;
  /** Takes the query of one of the app's contextual queries back to the
   * app's own, keeping the name the user gave it. */
  resetContextualQueryDefinition: (id: string) => void;
  /** Opens the records contextual query `id` finds for the record whose key is
   * `value` in a new query tab beside `besideTabId`, named after the query. */
  openContextualQueryTab: (
    besideTabId: string,
    id: string,
    value: string,
  ) => void;
  /** Re-runs `loadSources` and `loadPresets` — the Explorer's manual refresh. */
  refetchSources: () => void;
  /** Refetches live topic `topic` because another device changed it, and
   * merges it in (`specs/2026-11-live-updates`): an edit of this device's
   * still waiting to be written keeps its local version, and a list that came
   * back the same changes nothing. Definitions follow, the data shown under
   * them doesn't: a page whose rows no longer answer its query is marked
   * (`changedElsewhere`) rather than re-run. Resolves `false`, having changed
   * nothing, when `superseded()` says a write of this device's went out while
   * the list was on its way; the caller asks again once it has landed. */
  refreshLive: (topic: Topic, superseded: () => boolean) => Promise<boolean>;

  /** Loads the rating vocabulary (the whole `rating` table), unless it's
   * already loaded or in flight. Not a boot load: it compiles a Querydown
   * query, so it needs the schema, and it's wanted only once a menu offering
   * ratings is raised — which is where it's called from. A load that couldn't
   * run (no schema yet) or that failed leaves the next raise to try again. */
  loadRatings: () => void;

  toggleSidebar: () => void;
  setSidebarOpen: (open: boolean) => void;
  /** Set the explorer's width while dragging its resize handle; clamped, not
   * persisted. */
  setExplorerWidth: (px: number) => void;
  /** Persist the current width — called once when a drag ends. */
  commitExplorerWidth: () => void;
  /** Sets the theme override ("system" clears it) — the Settings menu's action. */
  setTheme: (pref: ThemePref) => void;
  /** Sets the audio-streaming quality preference — the Settings menu's action. */
  setAudioQuality: (pref: AudioQualityPref) => void;
  /** Turns one of the record editor's find-and-replace toggles on or off, for
   * every form from now on. */
  setFindOption: (option: keyof FindOptions, on: boolean) => void;
  /** Open (or focus) a saved source in a tab: a query tab, or a playlist tab
   * for a playlist (`kind: "playlist"` with its `playlistId`). */
  openTab: (source: {
    id: string;
    name: string;
    definition: string;
    kind?: SourceKind;
    playlistId?: string | null;
  }) => void;
  /** Open (or focus) the singleton Keyboard Shortcuts tab — the
   * `shortcuts.configure` command's and the Settings menu's action. */
  openShortcutsTab: () => void;
  closeTab: (id: string) => void;
  selectTab: (id: string) => void;
  /** The tab switcher's two commands: opens the overlay listing the tabs most
   * recently active first, highlighting the one `delta` steps from the active
   * tab (+1: the one before it, -1: the least recent), or — when it's open
   * already — moves the highlight by `delta`, wrapping. Does nothing for fewer
   * than two tabs. */
  stepTabSwitcher: (delta: 1 | -1) => void;
  /** Highlights the tab at `index` in the open tab switcher. */
  setTabSwitcherIndex: (index: number) => void;
  /** Closes the tab switcher, activating the highlighted tab — or the tab at
   * `index` in the list, for a click. */
  commitTabSwitcher: (index?: number) => void;
  /** Closes the tab switcher, leaving the active tab as it was. */
  cancelTabSwitcher: () => void;
  reorderTab: (id: string, toIndex: number) => void;
  /** Show or hide explorer folder `id`'s contents. */
  toggleFolderExpanded: (id: string) => void;
  /** Hide the contents of every explorer folder. */
  collapseAllFolders: () => void;
  /** Create a folder at the top of folder `parent` (null: the top level of
   * the Sources tree), expanded being empty, and start renaming it. */
  newFolder: (parent: string | null) => void;
  /** "Add query" in the explorer: asks for the new query's name in the tree,
   * at the top of folder `parent` (null: the top level), where it will be
   * saved ({@link AppActions.commitNewTreeQuery}). */
  addQuery: (parent: string | null) => void;
  /** Names the query {@link AppActions.addQuery} asked for: saves it, named
   * `name`, at the top of its folder, and opens it, as a new query opens. A
   * blank name adds nothing. */
  commitNewTreeQuery: (name: string) => void;
  /** Abandons the query {@link AppActions.addQuery} asked for. */
  cancelNewTreeQuery: () => void;
  /** Create an empty playlist, named for the current moment, at the top of
   * folder `parent` (null: the top level of the tree), and once it's saved (a
   * playlist is never unsaved) start renaming it in the explorer. It isn't
   * opened: there's nothing in it to see yet. */
  addPlaylist: (parent: string | null) => void;
  /** Start editing an explorer item's name in place. */
  beginTreeRename: (item: TreeItemRef) => void;
  /** Finish the in-place rename with `name` (`folder.rename` or
   * `source.rename`, which an open tab of the query follows); a blank or
   * unchanged name just ends it. */
  commitTreeRename: (item: TreeItemRef, name: string) => void;
  cancelTreeRename: () => void;
  /** Delete folder `id`, moving its contents out into its place. */
  deleteFolder: (id: string) => void;
  /** Move an explorer-tree item to `target` (a drag-and-drop's drop). Returns
   * whether anything moved. Dropping into an empty folder expands it. */
  moveTreeItem: (item: TreeItemRef, target: DropTarget) => boolean;
  /** Install an introspection document directly (dev/test seam — lets the
   * harness render schema-driven UI, the record editor above all, without a
   * backend). Takes the *enriched* JSON, as `schema.json` holds. */
  setSchemaJson: (json: string) => void;
  /** Compile + run the tab's *working* query, storing the structured result. */
  runQuery: (tabId: string) => void;
  /** Run the tab once, the first time it's viewed (idempotent per tab) —
   * unless it's a new query the user hasn't touched yet, which waits for them
   * to (`QueryTab.pristine`). */
  ensureRun: (tabId: string) => void;
  /** Inject a canned structured result for a tab (dev/test seam — bypasses the
   * compile/fetch/decode path). `lineage` stands in for the lineage analysis,
   * making the rows playable / editable without a real compile. */
  setResults: (
    tabId: string,
    result: QueryResult,
    lineage?: LineageMapping,
    /** Land these rows as a *refresh* of the ones already there rather than as
     * a new set — what a real re-run to identical SQL does, and the only way to
     * reach that path without one. */
    refresh?: boolean,
  ) => void;
  /** Re-points one result row at freshly-seeded values, exactly as the re-read
   * that follows a DML write does (dev/test seam — the tail of a row-context
   * write, without the write). `values` are raw, one per column of the result
   * in order (hidden columns included, matching a real re-read's projection).
   * Unlike {@link setResults} this keeps the selection, the scroll position and
   * the lineage mapping: one row changed, not the rows. */
  setResultRow: (
    tabId: string,
    index: number,
    values: readonly unknown[],
  ) => void;
  /** Overwrite a tab's saved/working definitions directly (dev/test seam —
   * lets the harness reach a specific builder state without a backend). */
  setTabDefinitions: (
    tabId: string,
    saved: QueryDefinition,
    live: QueryDefinition,
  ) => void;

  /** Hand a tab's results scroll offset to the store on the way out of it, and
   * take it back on the way in — one `CanvasGrid` is shared by every tab, so
   * this is where a tab's place in its rows waits while another tab has the
   * grid (see `QueryPageState.scrollOffset`). */
  setResultsScroll: (tabId: string, offset: number) => void;

  /** Turn `tabId`'s results multi-select mode on or off. Turning it off leaves
   * the selection as it stands — the toolbar goes away, the selected rows
   * don't. */
  setMultiSelect: (tabId: string, on: boolean) => void;
  /** Turn range mode on or off within `tabId`'s multi-select mode (see
   * `QueryPageState.rangeSelect`). Does nothing while multi-select is off. */
  setRangeSelect: (tabId: string, on: boolean) => void;
  /** Apply a click on result row `index`, updating the selection: Shift extends a
   * range from the anchor, Ctrl/Cmd — or any plain click while multi-select
   * mode is on — toggles the row, and a plain click otherwise selects it
   * alone. A plain click in multi-select's range mode grows the range from
   * its origin to the row instead (see `rangedSelection`). */
  clickRow: (
    tabId: string,
    index: number,
    mods: { shift: boolean; ctrl: boolean },
  ) => void;
  /** Open result row `index` — what a double click on it does, and Enter on
   * the selection (`openSelectedRow`), so the two can't drift apart. On a
   * query of albums, opens the row's album's tracks in a new tab, and on a
   * query of artists, the row's artist's albums (`openNavigationFor`).
   * Otherwise, if the query's rows are tracks, plays that row's track (queuing
   * the rows after it). */
  openRow: (tabId: string, index: number) => void;
  /** {@link AppActions.openRow} on the row the arrow keys last moved to — the
   * selection's lead, or its first row when the lead has left it. Backs the
   * `results.open_selected` command. Does nothing with no row selected. */
  openSelectedRow: (tabId: string) => void;
  /** Move the result-row selection one row down (`forward`) or up. With
   * `extend`, grow the selection from the anchor to the new row (Shift+Arrow);
   * otherwise select just the new row. Clamps at the ends and scrolls the row
   * into view. Backs the `results.select_*` / `results.extend_*` commands. */
  moveRowSelection: (tabId: string, forward: boolean, extend: boolean) => void;
  /** Select just the first result row of `tabId`, or the `last`, and scroll it
   * into view. Backs `results.select_first` / `results.select_last`. */
  selectEdgeRow: (tabId: string, last: boolean) => void;
  /** Select every result row of `tabId`. Backs `results.select_all`. */
  selectAllRows: (tabId: string) => void;
  /** Select none of `tabId`'s result rows, keeping the place the arrow keys
   * count from. Multi-select mode stays on, ready for the next tap. */
  clearRowSelection: (tabId: string) => void;

  /** Replace `tabId`'s sidebar contents with these `records` of `table`, each
   * taken once; an empty list closes it. Used both to open on an arbitrary
   * (possibly multi-row) selection and to resync the open sidebar as the
   * selection changes underneath it. */
  setRecordEditorRecords: (
    tabId: string,
    table: string,
    records: readonly RecordRef[],
  ) => void;
  /** Opens `tabId`'s record editor on these `records` of `table` — a user
   * asking to edit them, so the form takes the keyboard focus as it opens (its
   * first field's label). {@link AppActions.setRecordEditorRecords} with the
   * focus request; an empty list closes the editor and asks for nothing. */
  openRecordEditor: (
    tabId: string,
    table: string,
    records: readonly RecordRef[],
  ) => void;
  /** Opens `tabId`'s record editor on the selected rows' records
   * (`openRecordEditor`): the first of them picks the table (context-menu
   * order — a row's "primary" table), and the rest of the selection is
   * filtered down to records of that same table, mirroring the "Dynamic
   * updates" resync. Does nothing when the selection identifies no record. */
  editSelectedRows: (tabId: string) => void;
  /** Puts `records` of `table` — records the editor is showing embedded in
   * the ones it's on — at the top level of `tabId`'s record editor, keeping
   * what it was on to go back to (`RecordEditorTarget.back`), as deep as the
   * user goes. Opens the editor as `openRecordEditor` does when it's closed. */
  pushRecordEditor: (
    tabId: string,
    table: string,
    records: readonly RecordRef[],
  ) => void;
  /** "Go back": returns `tabId`'s record editor to the records it was on
   * before the last {@link AppActions.pushRecordEditor}. Does nothing when
   * there are none. */
  popRecordEditor: (tabId: string) => void;
  /** Close `tabId`'s record-editor sidebar. */
  closeRecordEditor: (tabId: string) => void;
  /** Opens `tabId`'s record editor on a new record of the page's base table
   * (`selectNewRecordTable`) — the toolbar's "New …" button. The new record is
   * none of the rows, so the row selection is put down, and the editor stays
   * on it rather than following the selection until the user selects a row
   * again. Coming back to a draft the user left unsaved picks it up again.
   * Does nothing on a page with no table to add to. */
  openNewRecord: (tabId: string) => void;
  /** What follows the record editor's save of a record it was creating: the
   * editor moves on to the record the database now holds, keyed by `key`, and
   * the page re-runs, so the record shows among the rows when they include it. */
  recordCreated: (tabId: string, table: string, key: RecordKey) => void;
  /** The `results.edit_selected` command: closes `tabId`'s record editor when
   * the user is working in it (`editorFocused` — the keyboard focus is
   * somewhere inside it), and otherwise brings the user to it — opening it on
   * the row selection when it's closed, and putting the focus on its first
   * field either way (`focusRecordEditor`). */
  toggleRecordEditor: (tabId: string, editorFocused: boolean) => void;
  /** Ask `tabId`'s record editor form to take the keyboard focus, opening the
   * editor on the row selection first when it's closed — the `record.focus`
   * command. Nothing happens when there's no editor to open. */
  focusRecordEditor: (tabId: string) => void;
  /** Clear the pending record editor focus request once it has been applied. */
  clearRecordEditorFocus: () => void;
  /** The "Dynamic updates" cross-store wiring, installed once by
   * `createStores()`'s subscription on every page's selection and lineage
   * (state management: "Cross-store wiring"). For every tab with an open record
   * editor, re-points it at the tab's current result-row selection. It loops
   * over every tab because it has no component to key off. */
  resyncRecordEditors: () => void;
  /** Send the record editor's save through the DML API in the context of the
   * result rows `records` sit on: the operations run as one request, and those
   * rows are then re-read so the results show what they did (see
   * `query/rowDml.ts`). Resolves to the API's answer — which the form folds back
   * into itself — and rejects only when the write itself failed. */
  runRecordDml: (
    tabId: string,
    records: readonly RecordRef[],
    operations: DmlOperation[],
  ) => Promise<DmlResult>;
  /** Gives every track in `records` the rating `ratingId` — the "Rate"
   * dialog's pick. One `track.rating` update per record, run in the context of
   * the rows of `tabId` those records sit on, so each row shows its new rating
   * as soon as the write lands. A failure is reported and swallowed: the
   * dialog is already gone by then. */
  rateTracks: (
    tabId: string,
    records: readonly RecordRef[],
    ratingId: string,
  ) => void;
  /** The "Rate…" action: opens the dialog that gives the tracks among
   * `records` the rating the user picks ({@link AppActions.rateTracks}),
   * loading the rating vocabulary if it hasn't been. */
  requestRate: (tabId: string, records: readonly RecordRef[]) => void;
  /** The dialog's pick: closes it, and gives its tracks rating `ratingId`. */
  confirmRate: (ratingId: string) => void;
  /** Dismiss the "Rate" dialog, rating nothing. */
  cancelRate: () => void;
  /** The "Find cover art…" action: opens the dialog on the albums among
   * `records`, with every channel checked and "Re-fetch covers" not, and
   * reads their titles and covers. */
  requestFindCover: (tabId: string, records: readonly RecordRef[]) => void;
  /** Check or uncheck one of the dialog's channels. */
  setCoverSearchChannel: (
    channel: "folder" | "trackMetadata",
    on: boolean,
  ) => void;
  /** Check or uncheck the dialog's "Re-fetch covers". */
  setCoverSearchRefetch: (on: boolean) => void;
  /** Look for each album's cover where the dialog's channels say, one album
   * after another (only those without one, unless it re-fetches covers),
   * each found one becoming the album's cover. Then whatever shows albums is
   * read again, to show them: the open pages, the now-playing bar, and the
   * record editors that hold no unsaved changes. */
  startCoverSearch: () => Promise<void>;
  /** Close the "Find cover art" dialog. A search still going stops after the
   * album it's on. */
  closeCoverSearch: () => void;
  /** Set the record-editor sidebar's width while dragging the resize handle;
   * clamped, not persisted. */
  setRecordSidebarWidth: (px: number) => void;
  /** Persist the current width — called once when a drag ends, so a drag writes
   * to localStorage once rather than on every pointer move. */
  commitRecordSidebarWidth: () => void;

  /** Play the track at result row `index` of `tabId`, with the rows before it
   * as the previous context, and the queue and then the rows after it (or
   * after the last queued track) as the next. A no-op for non-track rows. A
   * queued track played this way leaves the queue. */
  playRow: (tabId: string, index: number) => void;
  /** Play track `id` from no tab's rows, as the global search does: nothing
   * before it, and nothing after it but the queue. A queued track played this
   * way leaves the queue. */
  playTrackAlone: (id: string) => void;
  /** Queues the tracks of rows `rows` of `tabId`, in the order shown, at
   * `place`: to play next, or after everything already queued. A track
   * already queued moves there. A no-op for rows that aren't tracks. */
  queueRows: (tabId: string, rows: Iterable<number>, place: QueuePlace) => void;
  /** Queues tracks `ids`, in that order, at `place`, from no tab's rows — as
   * the global search and the record editor do. A track already queued moves
   * there. */
  queueTracks: (ids: readonly string[], place: QueuePlace) => void;
  /** Takes the tracks of rows `rows` of `tabId` out of the queue. */
  unqueueRows: (tabId: string, rows: Iterable<number>) => void;
  /** Takes tracks `ids` out of the queue. */
  unqueueTracks: (ids: readonly string[]) => void;
  /** Alt+click, or a swipe right, on row `index` of `tabId`: takes its track
   * out of the queue when it's queued, and otherwise queues it last. A row in
   * the selection does that for every selected row, as the row's own track
   * says. The selection is left as it is. */
  toggleQueuedRow: (tabId: string, index: number) => void;
  /** Empties the queue. */
  clearQueue: () => void;
  /** Pause if playing, resume if paused. */
  togglePlayPause: () => void;
  /** Skip to the next queued track (the bar's "Next"). */
  skipNext: () => void;
  /** Skip back to the previous track; a no-op with none before it. */
  skipPrevious: () => void;
  /** Move the playhead `offset` seconds from where it is (negative seeks
   * back), clamped to the track. */
  seekBy: (offset: number) => void;
  /** Move the playing track's playhead to `seconds` (the bar's timeline). */
  seek: (seconds: number) => void;
  /** Dismiss the bar: stop playback (the bar's "Close"). What the user
   * queued stays queued. */
  stopPlayback: () => void;
  /** Jump to the playing track's row: activate its source tab, select the row and
   * scroll it into view (the bar's "Locate"). */
  locateCurrentTrack: () => void;
  /** Gives the tracks of `tabId`'s selected rows the most common rating — the
   * rating the most tracks in the collection hold. Asks the database each time,
   * since the answer moves as the collection is rated. The selected rows that
   * aren't tracks are left alone. */
  rateSelectedTracksMostCommon: (tabId: string) => void;
  /** Gives the playing track the most common rating. */
  ratePlayingTrackMostCommon: () => void;
  /** Moves the playing track's rating one step along the rating vocabulary:
   * `1` up, `-1` down. It stops at either end, and an unrated track can only go
   * up (to the lowest rating). */
  stepPlayingTrackRating: (direction: 1 | -1) => void;
  /** Seed the now-playing bar without touching the audio engine (dev/test seam —
   * lets the harness snapshot the bar with no backend or audio). */
  seedNowPlaying: (track: CurrentTrack, playback: AppState["playback"]) => void;

  /** The Save button: save an unsaved query (`query.add`), naming it for the
   * current moment, or — for a saved query whose last save failed — send its
   * working definition again now, rather than once the app goes quiet. */
  saveQuery: (tabId: string) => void;
  /** Open an unsaved copy of query `id` (from its working definition, when
   * it's open) in a new tab. */
  duplicateQuery: (id: string) => void;
  /** Save a copy of playlist `id` — its name, its definition (the working
   * one, when it's open) and its entries — at the top of its folder, and open
   * the copy in a new tab. */
  duplicatePlaylist: (id: string) => void;
  /** "Query: Convert to playlist": save a new playlist holding the tracks of
   * query tab `tabId`'s rows, in the order shown, at the top of the query's
   * folder, and open it in a tab beside the query's. A track playing from the
   * query plays on from the playlist (its "Locate" row, and what plays next).
   * A no-op unless `selectCanConvertToPlaylist`. */
  convertToPlaylist: (tabId: string) => void;
  /** Open a new unsaved query tab based on "track", seeded with that base's
   * default filter/sort/display presets, with its filter builder open and
   * taking the caret. It's pristine: its rows aren't loaded until the user
   * edits it or asks for them (`QueryTab.pristine`). */
  newQueryTab: () => void;
  /** Open every record of `table` in a new unsaved query tab, beside the
   * active one: the table's default sorting and display, and none of its
   * default filter presets. Does nothing until the presets have loaded
   * (`presetsStatus`), since the defaults are read from them. */
  openTableRecords: (table: string) => void;
  /** Step `tabId`'s page back by one step of its undo history (see
   * `state/undoHistory.ts`): for the query page, back to the definition it ran
   * before this one. An edit not yet run is a step of its own, so it's what
   * goes first. A step that wrote to the page's playlist entries sends their
   * inverse first, and steps back only once that has landed. Does nothing while
   * a write to the entries is in flight (`selectIsWriting`). */
  undo: (tabId: string) => void;
  /** Step `tabId`'s page forward again, after an undo, resending a step's entry
   * writes as undo does. */
  redo: (tabId: string) => void;
  /** Writes to `tabId`'s playlist entries as one undoable step. `prepare` runs
   * in the playlist's write queue, once every write queued before it has
   * settled, so what it reads is current. It resolves to the writes to send,
   * with an optional edit of the working definition that goes with them (or to
   * `undefined`, for nothing to do). Once the writes have landed, the step is
   * recorded, the edit applied, and the results reloaded as new rows. Writes
   * that come to nothing send no request, and leave a step of the edit alone
   * (or no step, without one). Resolves to whether the writes landed. A failed
   * request leaves the history alone, and the error bar has already reported
   * it. */
  writeStep: (
    tabId: string,
    prepare: () => Promise<PreparedStep | undefined>,
  ) => Promise<boolean>;
  /** "Playlist: Remove selected tracks" and "Remove from playlist": removes
   * the entries that rows `rows` of playlist page `tabId` list, as one step. A
   * no-op on any other page, or for rows that list no entry. Once the rows
   * reload, the one that followed the last of them is selected (or, when none
   * did, the last one before it that's still there). */
  removeRows: (tabId: string, rows: Iterable<number>) => void;
  /** "Remove these tracks": removes every entry playlist page `tabId`'s
   * filter matches (all its rows, not just the selected ones), then clears the
   * filter, as one step. Does nothing unless a filter applies, the rows on
   * screen are the filter's (`selectCanWriteFromRows`), and it matched
   * something. */
  removeMatching: (tabId: string) => void;
  /** "Remove duplicate tracks": takes every entry of playlist page `tabId`
   * that repeats a track an earlier one holds, keeping each track's first
   * place. Undoable, as any write to the entries is; says how many it took. */
  removeDuplicateEntries: (tabId: string) => void;
  /** "Keep only these tracks": {@link removeMatching} for every entry the
   * filter *doesn't* match. */
  keepMatching: (tabId: string) => void;
  /** "Commit this track order to playlist": renumbers every entry of playlist
   * page `tabId` 1…n in the order its sort puts them (entries its filter hides
   * included), then resets the sort to "Playlist order", leaving the filter as
   * it is, as one step. Does nothing unless a sort applies and the page could
   * write from its rows (`selectCanWriteFromRows`). */
  commitSort: (tabId: string) => void;
  /** "Add to playlist…": opens the dialog that adds the tracks of rows `rows`
   * of page `tabId` — in the order they're shown, leaving out rows without a
   * track — to the playlist the user picks. A no-op when none of the rows
   * holds a track. */
  requestAddToPlaylist: (tabId: string, rows: Iterable<number>) => void;
  /** "Add to playlist…" on tracks `trackIds` rather than on rows: opens the
   * dialog that adds them, in that order, as if chosen on page `tabId`. A
   * no-op with no tracks. */
  requestAddTracksToPlaylist: (
    tabId: string,
    trackIds: readonly string[],
  ) => void;
  /** The dialog's pick: closes it, and adds its tracks to playlist source
   * `sourceId` ({@link AppActions.addTracksToPlaylist}). */
  confirmAddToPlaylist: (sourceId: string) => void;
  /** The dialog's other pick, "New playlist": closes it, and saves a new
   * playlist named `name` at the top level of the explorer, holding its
   * tracks. A blank name adds nothing and leaves the dialog up. */
  confirmAddToNewPlaylist: (name: string) => void;
  /** Dismiss the "Add to playlist…" dialog, adding nothing. */
  cancelAddToPlaylist: () => void;
  /** "Delete track…": raises the "Delete records" dialog on the records of
   * `table` that some rows of page `tabId` identify, and starts working out
   * what deleting them takes (`record/deletePlan.ts`) under the choices
   * remembered from the last deletions. Nothing is written until
   * {@link AppActions.confirmRecordDelete}. */
  requestRecordDelete: (
    tabId: string,
    table: string,
    records: readonly RecordRef[],
  ) => void;
  /** The dialog's "Ignore this album in the future" choice: whether the albums
   * the deletion takes, asked for or not, are recorded as ignored as they go.
   * The plan is worked out again, sparing their artists. Not remembered: each
   * deletion starts with it off. */
  setRecordDeleteIgnore: (checked: boolean) => void;
  /** The reason the dialog records for every album it ignores. */
  setRecordDeleteIgnoreReason: (reason: string) => void;
  /** Makes one of the dialog's choices about relationship `relationshipId`:
   * whether the records that refer to a deleted one through it are deleted
   * too (`"referencing"`), or the records it leaves orphaned (`"orphans"`).
   * The choice is remembered for the next deletion, and the plan is worked
   * out again. */
  setRecordDeleteChoice: (
    kind: ChoiceKind,
    relationshipId: string,
    checked: boolean,
  ) => void;
  /** The dialog's "Delete the audio files" choice: whether the audio files of
   * the `file` records the deletion takes are deleted from the collection
   * along with them. Remembered for the next deletion. */
  setRecordDeleteAudioFiles: (checked: boolean) => void;
  /** The dialog's "Delete the rest of the folder" choice: whether the folders
   * the audio files' removal leaves with no audio in them are deleted whole,
   * with what else is in them. Only along with the audio. Remembered for the
   * next deletion. */
  setRecordDeleteFolders: (checked: boolean) => void;
  /** Deletes what the dialog shows, as one request. Once it lands, the dialog
   * closes and the page the records were chosen on reloads. A failure stays in
   * the dialog. Does nothing while a plan is being worked out. */
  confirmRecordDelete: () => void;
  /** Closes the dialog, deleting nothing. Not while a deletion is in flight. */
  cancelRecordDelete: () => void;
  /** Adds `trackIds`, in that order, to the end of playlist source
   * `sourceId`, as one request through its write queue, then reloads its page
   * (as new rows) if it's open and has run. Not a step in that page's undo
   * history, since it wasn't made from the page. A toast confirms the add.
   * Resolves once that's done, or once the write has failed, which the error
   * bar reports. */
  addTracksToPlaylist: (
    sourceId: string,
    trackIds: readonly string[],
  ) => Promise<void>;
  /** A press picked up row `row` of page `tabId` to drag it: the selection
   * when the row belongs to it, and otherwise the row alone, selected first
   * (as a click on it would select it). Rows that are tracks drag, and so do a
   * playlist's rows, which can be rearranged whether or not they're tracks.
   * Returns whether the rows were picked up, as {@link AppState.rowDrag}. */
  beginRowDrag: (tabId: string, row: number) => boolean;
  /** The rows being dragged are over source `sourceId` in the explorer, or
   * over no source (`null`), and over gap `gap` among the rows they came from
   * (`null`: not over those rows). Only a playlist other than the one they
   * came from would take their tracks. Only a playlist's page takes them back
   * among its rows, and only where that would move something, at a time it
   * can be written from its rows ({@link RowDrag.gap}). */
  hoverRowDrag: (sourceId: string | null, gap?: number | null) => void;
  /** The rows being dragged were let go (`drop`), or the drag was called off.
   * Dropped over a playlist, their tracks are added to its end
   * ({@link AppActions.addTracksToPlaylist}). Dropped among the rows of the
   * playlist they came from, they're moved there, shown at once, and the new
   * order is written as one undoable step, after which the rows reload with
   * the moved ones still selected. Returns whether they were dropped
   * anywhere. */
  endRowDrag: (drop: boolean) => boolean;
  /** Note a request to the backend, in flight until `settled` settles: a saved
   * query's edits aren't written until the app has been quiet for a while.
   * `createStores()` feeds every request the generated client sends
   * (`onRequest`) through here. */
  noteRequest: (settled: Promise<unknown>) => void;
  /** Write every saved query's pending edits now, quiet or not — for when the
   * page is being hidden, and may not get another chance. */
  flushSaves: () => void;
  /** Open a new unsaved query tab on exactly the records `query` finds — the
   * record editor's "open in a new tab" on a multi-record field. Its filter and
   * sort are `query`'s own; its display is the base table's default display
   * preset when there is one, and `query`'s otherwise. The tab goes in to the
   * right of `besideTabId` and becomes the active one. It's named `name`, when
   * given. */
  openRecordsTab: (
    besideTabId: string,
    query: RecordQuery,
    name?: string,
  ) => void;
  /** Open `childTable`'s records for `parents` (records of `parentTable`, as
   * result rows identify them) in a new query tab beside `tabId` — what the
   * record editor's "open in a new tab" does on the `childTable` field, without
   * opening the editor. A no-op when the schema has no such field, or no parent
   * has an `id` to point at. */
  showChildRecords: (
    tabId: string,
    parentTable: string,
    parents: readonly RecordRef[],
    childTable: string,
  ) => void;
  /** Open the `table` records of `artists` — the tracks credited to them, or
   * the albums holding those tracks — in a new query tab beside `tabId`: the
   * row menu's "Show artist tracks" and "Show artist albums". The filter is
   * exactly that; the sort and display are the table's defaults. A no-op when
   * no artist has an `id` to point at. */
  showArtistRecords: (
    tabId: string,
    artists: readonly RecordRef[],
    table: "track" | "album",
  ) => void;
  /** Take way `id` out of `records` (`query/recordNavigation.ts`): open the
   * records it leads to in a new query tab beside `tabId`. The one way every
   * menu offering these runs them. */
  navigateRecords: (
    tabId: string,
    id: RecordNavigationId,
    records: readonly RecordRef[],
  ) => void;

  /** Begin renaming open query or playlist `id`, seeding the buffer with its
   * current name, in its tab handle (the default) or its "Opened" row. */
  beginRename: (id: string, where?: RenamePlace) => void;
  /** Update the in-progress rename buffer. */
  setRenameBuffer: (text: string) => void;
  /** Commit the in-progress rename (`source.rename`); an empty name cancels. */
  commitRename: () => void;
  /** Abandon the in-progress rename. */
  cancelRename: () => void;

  /** Open the delete-confirmation modal for source `id`: a query (saved or
   * not) or a playlist. */
  requestDelete: (id: string) => void;
  /** Confirm the pending delete — `query.delete` for a query, or one `dml`
   * request deleting a playlist's entries, source and record — and close its
   * tab. */
  confirmDelete: () => void;
  /** Dismiss the delete-confirmation modal. */
  cancelDelete: () => void;

  /** Toggle a builder section open/closed (opening switches sections). */
  toggleBuilderSection: (tabId: string, section: Section) => void;
  /** Open a builder section (never closing it, unlike the toggle) and ask it to
   * take the caret — the `query.focus_*` commands' action. */
  focusBuilderSection: (tabId: string, section: Section) => void;
  /** Clear the pending focus request once it has been applied. */
  clearBuilderFocus: () => void;
  /** Open a query's wrench menu with its Base submenu open — the
   * `query.change_base` command. A playlist's page has no base, so nothing. */
  requestBaseMenu: (tabId: string) => void;
  /** Clear the pending Base submenu request once the submenu has opened. */
  clearBaseMenuRequest: () => void;
  /** Toggle the whole-query editor open/closed. */
  toggleFullEditor: (tabId: string) => void;
  /** Toggle a preset's inline editor open/closed. */
  toggleExpandPreset: (tabId: string, presetId: string) => void;
  /** Take the user to the editor holding the problem page `tabId` shows —
   * the error strip's "Show": its section opened with the caret in it, its
   * preset expanded, or — on the Data structure page — the prelude, the
   * table's setting or the computed column it's in opened. */
  revealDiagnostic: (tabId: string) => void;

  /** Move a tab's query onto another base table, keeping the hand-written filter
   * and reseeding everything else from the new table's default presets. Like
   * any edit, it touches a pristine query, so its rows load. Does nothing until
   * the presets have loaded (`presetsStatus`), since the defaults are read
   * from them. */
  setBase: (tabId: string, table: string) => void;
  /** Flatten a tab's sectioned query into one hand-written Querydown query and
   * open the editor on it. Until the presets have loaded, a sectioned query is
   * left alone: the presets it names are inlined into the text, and missing
   * ones would be dropped from it. */
  convertToFull: (tabId: string) => void;
  /** Replace a full-mode query's text. */
  setFullText: (tabId: string, text: string) => void;
  setFilterCustom: (tabId: string, text: string) => void;
  clearFilterCustom: (tabId: string) => void;
  /** Switch how the page's filter text is read, rewriting the text to suit
   * (`convertFilterText`): basic text becomes the Querydown it stood for, so
   * the filter finds the same records. */
  setFilterStrategy: (tabId: string, strategy: FilterStrategy) => void;
  toggleFilterPreset: (tabId: string, presetId: string) => void;
  setSectionContent: (
    tabId: string,
    section: "sort" | "display",
    content: SectionContent,
  ) => void;
  setSectionCustomText: (
    tabId: string,
    section: "sort" | "display",
    text: string,
  ) => void;
  reshuffle: (tabId: string, section: "sort" | "display") => void;
  revertLive: (tabId: string) => void;

  /** Changes preset `id`, for everything that uses it, at once: an open page
   * that uses it re-runs as it would for typed text, and a saved preset's write
   * is deferred until the app goes quiet (`api/idleQueue.ts`). */
  patchPreset: (id: string, patch: Partial<PresetFields>) => void;
  /** Switch how filter preset `id`'s definition is read, rewriting it to suit,
   * as {@link setFilterStrategy} does a page's filter. */
  setPresetFilterStrategy: (id: string, strategy: FilterStrategy) => void;
  /** Writes saved preset `id`'s waiting changes now, without waiting for the app
   * to go quiet: the user has left its editor. */
  flushPresetSave: (id: string) => void;
  /** What a preset's Save button does: creates an unsaved preset (a blank name
   * is refused), which also lets every query using it store the reference; or
   * retries a saved one's write. */
  savePreset: (id: string) => void;
  /** Takes back a saved preset's changes, back to what the backend has. An
   * unsaved preset is discarded: every page using it stops. */
  revertPreset: (id: string) => void;
  /** "Add new" in a section's options menu: a new, blank, unsaved preset, in
   * force in the section at once and open for editing. */
  addNewPreset: (tabId: string, section: Section) => void;
  /** Takes preset `id` out of `section` of the page: its section is left with
   * nothing (a playlist's sort, with "Playlist order"). */
  removePreset: (tabId: string, section: Section, id: string) => void;
  /** Takes preset `id` out of `section` of the page and copies its definition
   * into the custom Querydown: after what's there, for a filter. */
  inlinePreset: (tabId: string, section: Section, id: string) => void;

  /** Opens the "Save as preset" dialog on `definition`, written in
   * `filterStrategy` (a filter's; Querydown otherwise). */
  openPresetSave: (
    section: Section,
    definition: string,
    filterStrategy?: FilterStrategy,
  ) => void;
  cancelPresetSave: () => void;
  patchPresetSave: (patch: Partial<PresetSave>) => void;
  confirmPresetSave: (tabId: string) => void;

  // The Data structure page. Its presets are the builders', so a change made
  // in one shows in the other.
  /** Open (or focus) the singleton Data structure tab — the Settings menu's
   * and the `presets.manage` command's action. Given something to `reveal`, it
   * also opens the tree down to it and brings it into view. */
  openStructureTab: (reveal?: StructureReveal) => void;
  /** Open tree item `id` and bring it into view, the page being up already. */
  revealStructureItem: (id: string) => void;
  /** Clear the pending scroll to an item once it has been applied. */
  clearStructureReveal: () => void;
  /** Open the tree items `ids` (`query/structure.ts`), or close them. */
  setStructureExpanded: (ids: readonly string[], open: boolean) => void;
  /** Load every table's statistics, as the page does when it opens: a no-op
   * once they're loaded or on their way. */
  ensureTableSummaries: () => void;
  /** Load every table's statistics (`table.summarize`). */
  loadTableSummaries: () => Promise<void>;
  /** Read the tables again, and their statistics: the page's Refresh. */
  refreshStructure: () => void;
  /** Raises a dialog about the database's structure, in place of any that's
   * up. */
  openSchemaDialog: (dialog: SchemaDialog) => void;
  closeSchemaDialog: () => void;
  /** Changes the database's structure: `operations`, in order, as one
   * transaction (the `ddl` method). Resolves `null` once they're made and what
   * they changed has been read again — the schema, and every list that names a
   * table or a column — or the reason they were refused, when none of them is
   * made. A refusal is the caller's to show: it doesn't reach the error bar.
   *
   * Whatever is waiting to be written goes out first, since it names tables
   * and columns as they are now. Open pages run again afterwards, their rows
   * having been read under the structure before. */
  runDdl: (operations: readonly DdlOperation[]) => Promise<string | null>;
  /** Asks to rename or remove a table, a column, a computed column or a
   * custom comparison (`change`), which `operations` make: the stored
   * Querydown is checked against it (`query/structureChange/`), and the
   * review says what it updates and what it breaks. A rename that reaches
   * nothing is made straight away; anything else waits for
   * {@link AppActions.confirmStructureChange}. Resolves whether the change
   * was made, once it has been (false once it's cancelled).
   *
   * Whatever is waiting to be written goes out, and is answered, first, since
   * the check reads what's stored. */
  requestStructureChange: (
    change: StructureChange,
    operations: readonly DdlOperation[],
  ) => Promise<boolean>;
  /** Ticks or unticks the remedy of broken dependent `id`, and works the plan
   * out again. */
  setStructureChangeChoice: (id: string, on: boolean) => void;
  /** Makes the change under review: the plan's rewrites, its removals, then
   * the change itself, in one `ddl` request. Once it's made, what it changed
   * is read again and every open page shows its new definition, but no page
   * runs again: one whose SQL changed is marked out of date instead. A
   * refusal leaves the review up, saying why. */
  confirmStructureChange: () => Promise<void>;
  /** Drops the review, unless the change is being made. */
  cancelStructureChange: () => void;
  /** Open preset `id`'s inline editor on the page, or close it if it's
   * open. */
  toggleManagedPreset: (id: string) => void;
  /** Start a new, unsaved preset at the top of `baseTable`'s `section` on the
   * page (a section heading's "+"), opening the tree down to it. */
  openPresetDraft: (baseTable: string, section: Section) => void;
  /** Start an unsaved copy of preset `id` at the top of its own section on the
   * page. */
  duplicatePreset: (id: string) => void;
  /** Customizes built-in preset `id` by making an unsaved, editable copy of
   * it, named "<name> copy", which takes over as the default once saved where
   * the built-in is one. From page `tabId`'s builder, the copy takes the
   * built-in's place in its section there, with its editor open; without one,
   * it starts at the top of its section on the Data structure page. Either
   * way, its editor takes the caret in its definition. */
  editPresetCopy: (id: string, tabId?: string) => void;
  /** Consumes `presetDefinitionFocus`, once the editor has the caret. */
  clearPresetDefinitionFocus: () => void;
  /** Asks to delete preset `id`. An unsaved one has nothing to lose but its
   * text, and is discarded there and then. */
  requestPresetDelete: (id: string) => void;
  cancelPresetDelete: () => void;
  /** Deletes the preset pending confirmation. A definition that uses it is
   * left referring to it — the confirmation names each one — and fails to
   * compile until the reference is replaced. */
  confirmPresetDelete: () => void;
  openViewSql: (tabId: string) => void;
  closeViewSql: () => void;
  /** Open the "Export results data" dialog on `tabId`'s results (the wrench
   * menu's entry). */
  openExportData: (tabId: string) => void;
  setExportRows: (rows: ExportRows) => void;
  /** Put every visible column in the export ("Check all"), or leave them all
   * out ("Uncheck all"). */
  setExportAllColumnsIncluded: (included: boolean) => void;
  /** Put a column (by its `ResultColumn.index`) in the export or leave it
   * out. */
  setExportColumnIncluded: (column: number, included: boolean) => void;
  /** Write a formatted column as raw data, or as it's displayed. */
  setExportColumnRaw: (column: number, raw: boolean) => void;
  closeExportData: () => void;
  /** Copy the dialog's rows to the clipboard, closing it once they're there.
   * A gesture action: call it from the click itself. */
  copyExportData: () => void;
  /** Save the dialog's rows to a file the user picks, closing it once they're
   * saved (and leaving it open when they cancel the save dialog). A gesture
   * action, like {@link AppActions.copyExportData}. */
  downloadExportData: () => void;
  /** Open the About dialog — the Settings menu's entry and the
   * `app.check_for_updates` command's action. */
  openAbout: () => void;
  closeAbout: () => void;

  /** Opens the global search (`query/globalSearch.ts`), empty, or closes it
   * when it's open: the tab bar's magnifier, and `search.open`. */
  toggleGlobalSearch: () => void;
  closeGlobalSearch: () => void;
  /** What's typed into the global search: searched for once typing settles,
   * from each kind's first page. */
  setGlobalSearchText: (text: string) => void;
  /** Shows all three kinds of result, or one, and remembers the choice. All
   * three read the text as basic text: Querydown is offered with one kind
   * showing (`offersQuerydown`), and the text is kept as it's written. */
  setGlobalSearchScope: (scope: SearchScope) => void;
  /** Switches how the global search's text is read, rewriting it to suit
   * (`convertFilterText`), and searches again at once. */
  setGlobalSearchStrategy: (strategy: FilterStrategy) => void;
  /** Opens kind `kind`'s results for what's typed as a query in a new tab
   * beside the active one (`searchTabFilter`), closing the search. */
  openGlobalSearchInTab: (kind: SearchKind) => void;
  /** Turns kind `kind`'s results to page `page` (zero based). */
  setGlobalSearchPage: (kind: SearchKind, page: number) => void;
  /** Puts the highlight on result `index`, as listed. */
  setGlobalSearchHighlight: (index: number) => void;
  /** Moves the highlight `delta` results down (up, when negative), stopping at
   * the first and the last. */
  moveGlobalSearchHighlight: (delta: number) => void;
  /** Slides the actions of result `id` out from under it, or (null) puts
   * them away again. */
  revealGlobalSearchHit: (id: string | null) => void;
  /** Takes a result: runs `action` on its record, closing the search (a track
   * plays on its own, an album opens onto its tracks in a new query tab, …).
   * Without `action`, a result with one action (`searchActions`) runs that
   * one; one with several slides them out from under it instead (or puts them
   * back), and the search stays open. */
  chooseGlobalSearchHit: (hit: SearchHit, action?: RecordActionId) => void;

  /** Open (or focus) the singleton Logging tab — the Settings menu's entry. */
  openLogTab: () => void;
  /** Add an entry to the log (see `log/log.ts`), if logging is on: `message`
   * says what happened, `details` the state around it, a fact a line. */
  log: (
    source: LogSource,
    message: string,
    details?: readonly string[],
  ) => void;
  /** Turn logging on: from here on the app keeps a log, across reloads,
   * until it's turned off. Its first entry says where the app is running. */
  startLogging: () => void;
  /** Turn logging off. The log is kept, to be copied or cleared. */
  stopLogging: () => void;
  /** Copy the log to the clipboard as text, and say so in a toast. A gesture
   * action: call it from the click itself. */
  copyLog: () => void;
  /** Empty the log. Logging carries on if it's on, starting the new log with
   * where the app is running, as starting it does. */
  clearLog: () => void;
  /** Write the log to storage now, rather than with the next batch — for a
   * page that may be about to stop running. */
  flushLog: () => void;

  /** Store a setting's value and re-run the open queries under it. A value
   * equal to the default is stored as a *deletion* — the reset path. */
  saveSetting: (key: SettingKey, value: string) => void;
  /** Record the prelude editor's text as the user edits it. Text equal to the
   * prelude in force is no edit at all. */
  editPrelude: (text: string) => void;
  /** Save the prelude editor's text, if it has an edit, as the prelude. */
  savePrelude: () => void;
  /** Throw away the prelude editor's edit, going back to the saved prelude. */
  discardPrelude: () => void;
  /** Re-scan the collection on the server ("Re-scan collection" in the Settings
   * menu). Resolves when the scan has finished — the menu waits on it to close
   * itself — whether it succeeded or failed; a failure is the error bar's to
   * report, as it is for every other call. Nothing on screen is reloaded
   * afterwards: the open queries hold the rows they ran against, and re-running
   * them is the user's to ask for.
   *
   * A second call while one is in flight resolves immediately, doing nothing. */
  rescanCollection: () => Promise<void>;
  /** Records a failed RPC call for the error bar. `createStores()` feeds every
   * failure the generated client sees (`onRpcFailure`) through here. A repeat of
   * the failure already showing counts up rather than replacing it, and methods
   * in {@link UNREPORTED_METHODS} are ignored. */
  reportRpcFailure: (method: string, error: unknown) => void;
  /** Hide the error bar. */
  dismissRpcError: () => void;
  /** Take the confirmation toast off the screen before its time is up. */
  dismissToast: () => void;
}

/** What `openStructureTab` opens the tree down to: a table's presets (all three
 * sections, or one of them), the editor of one of a table's prelude settings,
 * computed columns or custom comparisons, or the Querydown prelude's
 * editor. */
export type StructureReveal =
  | { table: string; section?: Section }
  | { table: string; setting: PreludeSetting }
  | { table: string; computedColumn: string }
  | { table: string; comparison: string }
  | "prelude";

/** How long a confirmation toast stays on screen. */
export const TOAST_MS = 4000;

/** The file "Export results data" offers to save. */
const EXPORT_FILE_NAME = "RadioCrate-export.csv";

/** Builds the write half of the app store: every action closes over the
 * vanilla store's `getState`/`setState` plus the non-reactive internals that
 * never belonged in `AppState` (selection anchors, run tokens, debounce
 * timers, the audio engine). */
export function createAppActions(
  store: AppVanillaStore,
  env: AppEnv,
): {
  actions: AppActions;
  dispose: () => void;
  isApplyingRemote: () => boolean;
} {
  const get = store.getState;
  const set = store.setState;

  const stopWatchingSystemTheme = watchSystemTheme(env, () => get().theme);

  // Open tabs survive a reload: every change to the tab list — a tab's unsaved
  // edits included — or to which tab is active is written through, and
  // `initialState` restores it.
  const stopPersistingTabs = store.subscribe(
    (s) => [s.tabs, s.activeTabId, s.unsavedPresets] as const,
    ([tabs, activeTabId, unsavedPresets]) =>
      persistTabs(env, tabs, activeTabId, unsavedPresets),
    { equalityFn: shallow },
  );

  // So does the Data structure page's tree: which of its items are open.
  const stopPersistingStructure = store.subscribe(
    (s) => s.structure.expanded,
    (expanded) => persistStructureExpanded(env, Object.keys(expanded)),
  );

  // The tab stack: whichever way a tab becomes active (opened, selected,
  // restored), it goes to the top, and a closed one drops out.
  const stopTrackingTabHistory = store.subscribe(
    (s) => [s.tabs, s.activeTabId] as const,
    ([tabs, activeTabId]) => {
      const history = get().tabHistory;
      const next = reconcileTabHistory(history, tabs, activeTabId);
      if (next !== history) {
        set((s) => {
          s.tabHistory = next;
        });
      }
    },
    { equalityFn: shallow },
  );

  /** Settles a copy or save the export dialog started: closes the dialog once
   * it's done (`true`), leaves it open when the user declined (`false`), and
   * shows why when it failed. Only while it's still the dialog that started it
   * — the user may have closed it, or changed what it exports, meanwhile. A
   * failure shown from an earlier try is cleared as this one starts. */
  const finishExport = (done: Promise<boolean>): void => {
    set((s) => {
      if (s.exportData) s.exportData.error = null;
    });
    const asked = get().exportData;
    done.then(
      (ok) => {
        if (ok && get().exportData === asked) {
          set((s) => {
            s.exportData = null;
          });
        }
      },
      (err: unknown) => {
        if (get().exportData !== asked) return;
        set((s) => {
          if (s.exportData) {
            s.exportData.error = String(
              err instanceof Error ? err.message : err,
            );
          }
        });
      },
    );
  };

  /** Remembers the columns the open export dialog leaves out, for the next
   * export from a page with the same display preset — or forgets them, when
   * it leaves none out. Called as the export starts, whether or not it's then
   * completed: the choice of columns was made either way. */
  const rememberExportColumns = (): void => {
    const pending = get().exportData;
    const result = pending && get().pages[pending.tabId]?.result;
    if (!pending || pending.displayPreset === null || !result) return;
    persistExportColumns(
      env,
      pending.displayPreset,
      result.visible,
      pending.excludedColumns,
    );
  };

  // Tabs that have been auto-run once (the "have I run this tab yet" guard).
  const autoRun = new Set<string>();

  // Monotonic per-tab run token, so a slow lineage analysis (WASM load) from a
  // superseded run can't clobber a newer run's track-id mapping.
  const runTokens = new Map<string, number>();
  let runTokenSeq = 0;

  // The SQL each tab's rows on screen were compiled from. A run that compiles
  // to the same string is asking the same question again — a refresh — which is
  // what lets its answer land *under* the selection and the scroll position
  // rather than replacing them (see `setTabResult`). Non-reactive: nothing
  // renders from it.
  const lastRunSql = new Map<string, string>();

  // Which output columns of the SQL each tab's rows came from carry attachment
  // fields only (`attachmentColumns`), by that SQL: what an edit compiling to
  // the same SQL shows its kept rows with, without analyzing it again.
  // Non-reactive: the columns' metadata is what renders.
  const lastAttachmentColumns = new Map<
    string,
    { sql: string; columns: ReadonlySet<number> }
  >();

  // The run whose rows each tab last put on screen (its `runTokens` token). A
  // run's rows land only if no later run's have, so an edit's rows, kept and
  // landed at once (see `runEdited`), aren't overwritten by an earlier run's
  // fetch landing after them. Non-reactive.
  const landedTokens = new Map<string, number>();

  // The entries to select once a playlist page's next run lands, which is the
  // reload after a write to its entries: the ones a rearrangement just moved
  // (see `rearrangeRows`), or the one after the rows a removal took (see
  // `removeRows`). That reload lands as a refresh, keeping the user's place in
  // rows that are mostly the ones already on screen. Non-reactive: the
  // selection it leads to is what renders.
  const rearranged = new Map<string, ReadonlySet<string>>();

  // Where the playing track's row is expected among a tab's rows, once they
  // land, when the track was just handed over to that tab: the row the
  // track's own entry will be at, which a lookup by track id alone could miss
  // when the track is listed more than once (see `handOverPlayback`).
  // Consumed by `relocateCurrentTrack`. Non-reactive.
  const locateHints = new Map<string, number>();

  // The confirmation toast's pending dismissal, and the last one's `seq`.
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let toastSeq = 0;

  /** Puts a confirmation on screen for {@link TOAST_MS}, replacing any already
   * there. */
  const showToast = (text: string) => {
    clearTimeout(toastTimer);
    set((s) => {
      s.toast = { text, seq: ++toastSeq };
    });
    toastTimer = setTimeout(() => {
      set((s) => {
        s.toast = null;
      });
    }, TOAST_MS);
  };

  // Tabs whose result-row selection was emptied by their rows being replaced
  // (a re-run), not by the user, and hasn't been added to since. The record
  // editor's resync reads it to tell the two apart: the user putting the rows
  // down closes the editor, the rows changing underneath it doesn't (see
  // `resyncRecordEditors`). Opening the editor on a new record puts the
  // selection down the same way (`openNewRecord`): the record is none of the
  // rows, so an empty selection is no reason to close it. Non-reactive: the
  // selection is what renders.
  const sweptSelections = new Set<string>();

  // Trailing-debounced re-runs, keyed by tab id, so a burst of keystrokes in a
  // builder text input collapses into one query run once the user pauses.
  const runTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const cancelScheduledRun = (tabId: string) => {
    const pending = runTimers.get(tabId);
    if (pending !== undefined) {
      clearTimeout(pending);
      runTimers.delete(tabId);
    }
  };
  const scheduleRun = (tabId: string) => {
    cancelScheduledRun(tabId);
    runTimers.set(
      tabId,
      setTimeout(() => {
        runTimers.delete(tabId);
        runEdited(tabId);
      }, RUN_DEBOUNCE_MS),
    );
  };

  // Problems with what's being typed, keyed by tab id, each waiting for a
  // pause in the typing before it's shown (see `nextShown`). Non-reactive:
  // the page's `diagnostic` is what renders.
  const settleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const cancelSettle = (tabId: string) => {
    const pending = settleTimers.get(tabId);
    if (pending !== undefined) {
      clearTimeout(pending);
      settleTimers.delete(tabId);
    }
  };

  /** Shows `diagnostic` on page `tabId` now (`null` clears it), dropping any
   * problem that was waiting to show. */
  const showDiagnostic = (tabId: string, problem: QueryDiagnostic | null) => {
    cancelSettle(tabId);
    const diagnostic = shownProblem(problem);
    if ((get().pages[tabId]?.diagnostic ?? null) === diagnostic) return;
    set((s) => {
      // Not `pageDraft`: a tab closed meanwhile took its page with it.
      const page = s.pages[tabId];
      if (page) page.diagnostic = castDraft(diagnostic);
    });
  };

  /** Brings page `tabId`'s error strip up to date with `latest`, the problem
   * (or none) with the definition just typed — slow to complain, quick to
   * forgive (see `nextShown`). */
  const settleDiagnostic = (tabId: string, latest: QueryDiagnostic | null) => {
    const shown = get().pages[tabId]?.diagnostic ?? null;
    const next = nextShown(shown, shownProblem(latest));
    if (!next.settle) {
      showDiagnostic(tabId, next.show);
      return;
    }
    cancelSettle(tabId);
    settleTimers.set(
      tabId,
      setTimeout(() => showDiagnostic(tabId, latest), DIAGNOSTIC_SETTLE_MS),
    );
  };

  /** Compiles page `tabId`'s working definition there and then, for what
   * it's worth knowing before running it: `null` if it compiles, the problem
   * if it doesn't, or `undefined` if there's no telling yet (the compiler or
   * the schema is still loading). */
  const checkLive = (tabId: string): QueryDiagnostic | null | undefined => {
    const t = selectPageTab(get(), tabId);
    const schemaJson = get().schema.json;
    if (!t || schemaJson === undefined || !querydownLoaded()) return undefined;
    try {
      compilePage(t, schemaJson);
      return null;
    } catch (err) {
      return toDiagnostic(err);
    }
  };

  // Edits to saved sources and presets, waiting for the app to go quiet before
  // they're written — one write per tab id (carrying its latest definition) or
  // per preset (`presetSaveKey`).
  const saves = new IdleQueue(AUTOSAVE_IDLE_MS);

  // Whether a rating-vocabulary load is in flight, so raising the menu twice
  // before the first answer lands doesn't run the query twice. Non-reactive:
  // `ratings.status` is what renders, and it can't tell "in flight" from
  // "hasn't started".
  let ratingsLoading = false;

  let rowPatchSeq = 0;
  let revealSeq = 0;
  let builderFocusSeq = 0;
  let recordEditorFocusSeq = 0;

  /** Mutates a query tab in place through a mutator, a no-op when `tabId` isn't
   * an open query tab. Every write to a query tab's fields goes through here:
   * `tabs` holds a union of page kinds, so the narrowing has to happen inside the
   * update rather than in a store path. */
  const editQueryTab = (tabId: string, mutate: (t: QueryTab) => void) => {
    set((s) => {
      const t = s.tabs.find((x) => x.id === tabId);
      if (t?.kind === "query") mutate(t);
    });
  };

  /** {@link editQueryTab} for any page tab: a query's or a playlist's. */
  const editPageTab = (tabId: string, mutate: (t: PageTab) => void) => {
    set((s) => {
      const t = s.tabs.find((x) => x.id === tabId);
      if (t?.kind === "query" || t?.kind === "playlist") mutate(t);
    });
  };

  /** Puts `def` in page tab `t`'s `field`. A page only ever holds definitions
   * of its own kind (its history and its saves hold ones it produced), so the
   * kinds always match; the check is what lets the types follow that. */
  const assignDefinition = (
    t: PageTab,
    field: "saved" | "live",
    def: PageDefinition,
  ) => {
    if (t.kind === "query") {
      if (isQueryDefinition(def)) t[field] = def;
    } else if (!isQueryDefinition(def)) {
      t[field] = def;
    }
  };

  /** Compiles page tab `t`'s working definition as its kind calls for: a
   * query through `compileSavedQuery`, a playlist's entry listing through
   * `compilePlaylist`. Throws as they do. */
  const compilePage = (t: PageTab, schemaJson: string) => {
    const presets = selectEffectivePresets(get());
    const prelude = selectPrelude(get());
    return t.kind === "playlist"
      ? compilePlaylist(t.playlistId, t.live, presets, schemaJson, prelude)
      : compileSavedQuery(t.live, presets, schemaJson, prelude);
  };

  // Writes to playlists' entries, run one at a time per playlist, keyed by
  // source id (which is also its tab's id). A page's `writing` flag mirrors
  // whether its key has anything in flight or waiting.
  const entryWrites = new WriteQueue((key, busy) => {
    set((s) => {
      // Not `pageDraft`: a playlist that isn't open has no page to mark.
      const page = s.pages[key];
      if (page) page.writing = busy;
    });
  });

  /** The draft of `tabId`'s page, created empty by the first write to it. Only
   * for writes: a read goes through `s.pages[tabId]?.…`, which never creates
   * one. */
  const pageDraft = (s: Draft<AppState>, tabId: string) =>
    (s.pages[tabId] ??= castDraft({
      ...emptyPage(),
      writing: entryWrites.busy(tabId),
    }));

  /** Installs a tab's decoded result, forcing a fresh object reference.
   *
   * `QueryResult` is a class, so assigning one at a store leaf always swaps the
   * reference — Immer never drafts a class instance (see the unit tests), so
   * the new value simply replaces the old one, same as every other write.
   *
   * `refresh` says these rows *replace the same query's* rows rather than
   * answering a new question (see `QueryPageState.resultIsRefresh`), and is
   * what keeps everything the user had built on top of the old rows —
   * selection, multi-select mode, the open record editor, the scroll position,
   * the lineage mapping — standing instead of being swept away. The one thing a
   * refresh still has to touch is a selected row that came back shorter than
   * the rows it pointed into.
   *
   * Either way the open record editor stays open: a selection these rows empty
   * is noted in `sweptSelections`, so the resync leaves the editor where it
   * is rather than reading it as the user deselecting. */
  const setTabResult = (
    tabId: string,
    result: QueryResult,
    refresh = false,
  ) => {
    // What a refresh has to do about rows the re-run came back too short for,
    // worked out here rather than inside the producer below: a selection holds
    // a `Set`, and *reading* one through a draft is what would ask Immer for
    // the MapSet plugin this store deliberately does without (see
    // `RowSelection`). `trimmed` is `selected` itself when nothing changes,
    // which leaves the reference alone so the record editor's resync doesn't
    // wake up for a refresh that moved nothing, and `undefined` when nothing
    // selected is left.
    const selected = get().pages[tabId]?.selection;
    const trimmed =
      refresh && selected
        ? trimmedSelection(selected, result.rowCount)
        : undefined;
    if (selected?.rows.size && trimmed === undefined) {
      sweptSelections.add(tabId);
    }
    set((s) => {
      // `castDraft` here (and at the other `readonly`-bearing assignments
      // below) is a type-only escape hatch: Immer's `Draft<T>` mapped type
      // can't express a `readonly T[]` field (a quirk of its `T extends
      // any[]` check), which every one of these framework-free result/lineage
      // types has somewhere. Nothing here is ever mutated *through* the
      // draft — each is a wholesale replacement — so there's nothing for
      // Immer to actually draft at runtime.
      const page = pageDraft(s, tabId);
      page.result = castDraft(result);
      page.resultIsRefresh = refresh;
      if (refresh) {
        // Same query, same rows: everything pinned to a row index still means
        // what it meant, so nothing else here is touched.
        if (trimmed !== selected) {
          if (trimmed) page.selection = castDraft(trimmed);
          else {
            // Nothing selected is left: multi-select mode goes with it, rather
            // than leaving a toolbar counting rows that are gone.
            delete page.selection;
            page.multiSelect = false;
            page.rangeSelect = false;
          }
        }
        return;
      }
      // New rows invalidate the old selection and any prior lineage mapping (the
      // latter is repopulated asynchronously by `analyzeLineage`). Multi-select
      // mode goes with the selection it was made for, rather than leaving a
      // toolbar counting rows that are gone.
      delete page.selection;
      page.multiSelect = false;
      page.rangeSelect = false;
      delete page.lineage;
      // Nor is the place in the old rows a place in these ones.
      page.scrollOffset = 0;
      // The playing and queued tracks' rows belonged to the rows just
      // replaced; they're re-located once the new mapping lands (see
      // `analyzeLineage`).
      for (const track of tracksFrom(s, tabId)) track.rowIndex = null;
    });
  };

  /** Off the critical path: traces the compiled SQL's output columns back to
   * their source table columns, then lands what they say ({@link landLineage}).
   * `sources` is the analysis when the run already started it (see
   * `runPage`).
   *
   * Guarded by `token` so a superseded run can't win a race; a query with no
   * traceable ids simply leaves the mapping cleared (`setTabResult` already
   * dropped the previous run's). */
  const analyzeLineage = async (
    tabId: string,
    sql: string,
    result: QueryResult,
    token: number,
    sources: Promise<ColumnSources | undefined> = analyzeColumnSources(sql),
  ) => {
    const traced = await sources;
    if (runTokens.get(tabId) !== token) return; // a newer run superseded this one
    landLineage(tabId, traced, result);
  };

  /** Caches the two things the rows' affordances need from the analysis of
   * their SQL, `sources` — which output column carries `track.id`
   * (double-click plays) and, per table whose primary key the rows carry,
   * which output columns carry it (right-click edits the record). A positional
   * mapping only: the per-row values are read back out of `result` on demand,
   * not snapshotted here. `undefined` sources (SQL that couldn't be analyzed)
   * land nothing. */
  const landLineage = (
    tabId: string,
    sources: ColumnSources | undefined,
    result: QueryResult,
  ) => {
    if (!sources) return; // unparseable — no affordances
    // A list of track ids isn't a playable row (an aggregated `[track.id, …]`).
    const isListColumn = (i: number) => result.columns[i]?.isList ?? false;
    const trackCol = trackIdColumn(sources);
    const playable = trackCol !== undefined && !isListColumn(trackCol);
    const schemaJson = get().schema.json;
    // Only the current schema's tables are the record editor's. So a playlist
    // page's rows stand for their tracks alone: the entries, in `app`, aren't
    // for editing ("Edit track", never "Edit playlist_track").
    const records = schemaJson
      ? recordKeyColumns(sources, parseSchemaTables(schemaJson))
          // A key whose value arrives as a list identifies no one record.
          .filter((k) => !k.keyIndices.some(isListColumn))
      : [];

    set((s) => {
      pageDraft(s, tabId).lineage = castDraft({
        trackIdColumn: playable ? trackCol : undefined,
        records,
      });
    });
    if (!playable) return;
    relocateTracks(tabId);
  };

  /** Re-locates the rows of the tracks picked from a tab — the playing one,
   * and the queued ones — in the rows it has just landed, so "Locate" keeps
   * working across a re-run (mirrors `maybe_revalidate_current_track_index`),
   * and recomputes the play order around them: the surrounding tracks may
   * have moved, been added, or dropped. A track that can no longer be found
   * leaves what followed it as it was: there's no row to recompute it
   * around. */
  const relocateTracks = (tabId: string) => {
    const s = get();
    const ct = s.currentTrack;
    const moved = tracksFrom(s, tabId);
    if (moved.length === 0) return;
    // A hint is good for the first rows that can be searched, and only while
    // it still points at the playing track. Otherwise a track looks first
    // where it was, which is where a refresh leaves it.
    const hint = locateHints.get(tabId);
    if (s.pages[tabId]?.lineage?.trackIdColumn !== undefined) {
      locateHints.delete(tabId);
    }
    const find = (track: TrackAnchor, near: number | null | undefined) =>
      near != null && selectTrackIdAt(s, tabId, near) === track.id
        ? near
        : selectLocateRow(s, tabId, track.id);
    const rows = new Map(
      moved.map((track) => [
        track,
        find(track, track === ct ? (hint ?? track.rowIndex) : track.rowIndex),
      ]),
    );
    set((d) => {
      if (ct && rows.has(ct) && d.currentTrack) {
        d.currentTrack.rowIndex = rows.get(ct)!;
      }
      if (s.queuedTracks.some((track) => rows.has(track))) {
        d.queuedTracks = castDraft(
          s.queuedTracks.map((track) =>
            rows.has(track) ? { ...track, rowIndex: rows.get(track)! } : track,
          ),
        );
      }
    });
    syncQueue();
  };

  /** Moves the playing track over to tab `tabId`, where it's row `row` (or
   * will be, once that tab's rows land): "Locate" finds it there from then
   * on, and the play queue follows that tab's rows. */
  const handOverPlayback = (tabId: string, row: number) => {
    set((s) => {
      if (!s.currentTrack) return;
      s.currentTrack.sourceTabId = tabId;
      s.currentTrack.rowIndex = null;
    });
    locateHints.set(tabId, row);
    relocateTracks(tabId);
  };

  /** Records `tabId`'s working definition in its undo history: whatever it's
   * become since the last checkpoint is a step. Held off while a write to the
   * page's entries is in flight, since the history is that write's to move
   * until it lands. An edit made meanwhile is recorded by the next checkpoint
   * instead. */
  const checkpoint = (tabId: string) => {
    if (!get().pages[tabId]?.writing) recordLive(tabId);
  };

  /** {@link checkpoint}, whether or not a write is in flight. */
  const recordLive = (tabId: string) => {
    const live = selectPageTab(get(), tabId)?.live;
    if (!live) return;
    const history = get().pages[tabId]?.undo ?? EMPTY_HISTORY;
    const next = checkpointHistory(history, live, pageDefsEqual);
    if (next === history) return;
    set((s) => {
      pageDraft(s, tabId).undo = castDraft(next);
    });
  };

  /** Re-runs page `tabId`'s query, fetching its rows. */
  const runQuery = (tabId: string) => runPage(tabId, false);

  /** Re-runs page `tabId`'s query for an edit to its definition. An edit that
   * compiles to the SQL the rows on screen came from asks for the same rows,
   * so they're kept rather than fetched again, and only shown the way the
   * edit's annotations now say (a column's width, its formatter). */
  const runEdited = (tabId: string) => runPage(tabId, true);

  /** {@link runQuery}, or with `reuseRows`, {@link runEdited}. */
  const runPage = (tabId: string, reuseRows: boolean) => {
    const t = selectPageTab(get(), tabId);
    if (!t) return;
    // An immediate run supersedes any run this tab had pending on the debounce.
    cancelScheduledRun(tabId);
    // Once its rows have been asked for, a new query is pristine no more.
    touch(tabId);
    // Every run is an undo checkpoint: what the user can step back to is what
    // they've seen the rows of.
    checkpoint(tabId);
    autoRun.add(tabId);
    const token = ++runTokenSeq;
    runTokens.set(tabId, token);
    set((s) => {
      pageDraft(s, tabId).running = true;
    });
    // The working definition this run compiled (once it has), and whether
    // it's still the one in force — a run's verdict on any other is stale.
    let compiled: PageDefinition | undefined;
    const isLive = (def: PageDefinition | undefined) =>
      def === undefined || selectPageTab(get(), tabId)?.live === def;
    void (async () => {
      try {
        await querydownReady();
        // Re-read after the await (store rule 4): the tab's working
        // definition may have moved on while the compiler was loading.
        const current = selectPageTab(get(), tabId);
        const schemaJson = get().schema.json;
        if (!current || schemaJson === undefined) return;
        compiled = current.live;
        const { sql, columnAnnotations } = compilePage(current, schemaJson);
        // Where a schema has attachment fields, how a column is shown can
        // depend on where its values come from (a column of them shows
        // thumbnails), which is the lineage's to say. So the analysis starts
        // as the query is sent, rather than once its rows are in, and the rows
        // land with it, at their height from the first (spec §11.2). Without
        // any, nothing waits on it.
        const lineage = hasAttachmentFields(get().schema.allTables)
          ? analyzeColumnSources(sql)
          : undefined;
        const onScreen = get().pages[tabId]?.result;
        if (reuseRows && onScreen && lastRunSql.get(tabId) === sql) {
          // The same rows, as a refresh would bring them back: everything
          // pinned to them (selection, scroll, lineage, the playing track's
          // row) still stands. Rows that look no different aren't news.
          const kept = lastAttachmentColumns.get(tabId);
          const result = reannotateResult(
            onScreen,
            columnAnnotations,
            kept?.sql === sql ? kept.columns : undefined,
          );
          landedTokens.set(tabId, token);
          if (result !== onScreen) setTabResult(tabId, result, true);
          set((s) => {
            const page = pageDraft(s, tabId);
            page.runFailed = false;
            if (page.changedElsewhere) page.changedElsewhere = false;
          });
          if (isLive(compiled)) showDiagnostic(tabId, null);
          // The analysis of these rows may still have been under way, under
          // the token this run has just superseded.
          if (get().pages[tabId]?.lineage === undefined) {
            void analyzeLineage(tabId, sql, result, token, lineage);
          }
          return;
        }
        const table = await runSql(sql);
        // Started as the query was sent, so it has had the round trip to
        // finish in.
        const sources = await lineage;
        // A run begun after this one has already put its rows on screen
        // (rows it kept, which land at once): these would be older news.
        if ((landedTokens.get(tabId) ?? 0) > token) return;
        // The columns that show thumbnails unless annotated otherwise. Read
        // after the awaits: the schema is the one the rows land into.
        const attachments = sources
          ? attachmentColumns(sources, get().schema.allTables)
          : undefined;
        // Decode the result once, here — never per resize/frame (§6). Display
        // text is derived from it on read, not precomputed.
        const result = buildResultFromArrow(
          table,
          columnAnnotations,
          attachments,
        );
        // A run that compiled to the SQL the rows on screen came from is a
        // *refresh* — the Refresh button, or a pull. (An edit that compiles to
        // it keeps the rows instead, above.) The same
        // question asked again, so what the user built on the last answer
        // (selection, editor, scroll) survives it; see `setTabResult`.
        const page = get().pages[tabId];
        const sameSql = lastRunSql.get(tabId) === sql;
        // The reload after a rearrangement brings back the rows on screen, in
        // the order they were dropped in (or, if the write failed, in the
        // stored order), and lands as a refresh too: the place in them is
        // kept, and the moved entries are selected again where they are now.
        const moved = rearranged.get(tabId);
        rearranged.delete(tabId);
        const refresh =
          page?.result !== undefined && (sameSql || moved !== undefined);
        lastRunSql.set(tabId, sql);
        if (attachments) {
          lastAttachmentColumns.set(tabId, { sql, columns: attachments });
        } else lastAttachmentColumns.delete(tabId);
        landedTokens.set(tabId, token);
        setTabResult(tabId, result, refresh);
        if (moved) selectEntryRows(tabId, result, moved);
        set((s) => {
          const page = pageDraft(s, tabId);
          page.runFailed = false;
          if (page.changedElsewhere) page.changedElsewhere = false;
        });
        if (isLive(compiled)) showDiagnostic(tabId, null);
        if (refresh && sameSql && page?.lineage !== undefined) {
          // Identical SQL maps its columns identically, so the mapping the tab
          // already holds is the mapping these rows want — and re-deriving it
          // would only churn the reference the record editor's resync watches.
          // The *rows* did move, though, so the playing and queued tracks are
          // looked up again.
          relocateTracks(tabId);
        } else if (lineage) {
          // The analysis these rows waited for: what they are lands with them.
          if (runTokens.get(tabId) === token) {
            landLineage(tabId, sources, result);
          }
        } else {
          // Off the critical path, figure out what these rows *are* — tracks to
          // play, records to edit. Deliberately not awaited: the results are
          // already shown, and the WASM lineage analysis is heavy.
          void analyzeLineage(tabId, sql, result, token);
        }
      } catch (err) {
        console.error("query run failed", err);
        if ((landedTokens.get(tabId) ?? 0) > token) return;
        rearranged.delete(tabId);
        set((s) => {
          const page = s.pages[tabId];
          if (page) page.runFailed = true;
        });
        // Shown at once: nobody's typing it. Unless the definition has moved
        // on since, when the problem is with text that's no longer there.
        if (isLive(compiled)) showDiagnostic(tabId, toDiagnostic(err));
      } finally {
        set((s) => {
          // Not `pageDraft`: a tab closed mid-run took its page with it, and
          // a finished run shouldn't bring it back.
          const page = s.pages[tabId];
          if (page) page.running = false;
        });
      }
    })();
  };

  /** Changes a tab's working definition, then re-runs its query: `"now"`, or
   * `"debounced"` for the builder's free-text editors, whose state update still
   * lands immediately (so the controlled input stays in sync) while the run
   * waits for a pause in the typing. Either touches a pristine query.
   *
   * The one way a page's definition changes — every edit, rebase, revert,
   * undo and redo comes through here — so a saved query's or a playlist's save
   * is deferred from here too. */
  const changeLive = (
    tabId: string,
    change: (t: PageTab) => void,
    run: "now" | "debounced",
  ) => {
    if (!selectPageTab(get(), tabId)) return;
    editPageTab(tabId, change);
    deferSave(tabId);
    touch(tabId);
    if (run === "now") {
      runEdited(tabId);
      return;
    }
    runAfterTyping(tabId);
  };

  /** Re-runs page `tabId` for text just typed into one of its editors, once
   * the typing pauses. Typed text is checked as it's typed. Text that doesn't
   * compile isn't run at all — there'd be nothing to show for it but the same
   * error — and a run of what was there a keystroke ago, still waiting, is
   * called off. */
  const runAfterTyping = (tabId: string) => {
    const problem = checkLive(tabId);
    if (problem === undefined) {
      scheduleRun(tabId);
      return;
    }
    settleDiagnostic(tabId, problem);
    if (problem === null) {
      scheduleRun(tabId);
      return;
    }
    cancelScheduledRun(tabId);
    set((s) => {
      pageDraft(s, tabId).runFailed = true;
    });
  };

  /** Ends `tabId`'s pristine state, if it's in it: the user has interacted
   * with the new query, and its rows load from now on. */
  const touch = (tabId: string) => {
    if (!selectIsPristine(get(), tabId)) return;
    editQueryTab(tabId, (t) => {
      delete t.pristine;
    });
  };

  /** Formulates the save of saved source `tabId`'s working definition as it
   * stands, and holds it until the app goes quiet — replacing any save of it
   * already waiting. An unsaved query's edits stay in its tab. */
  const deferSave = (tabId: string) => {
    const t = selectPageTab(get(), tabId);
    if (!t || !selectIsPersisted(get(), tabId)) return;
    const def = t.live;
    saves.defer(tabId, () => writeDefinition(tabId, def));
  };

  /** Whether preset `id` is one the backend hasn't heard of. */
  const isUnsavedPreset = (id: string) =>
    get().unsavedPresets.some((p) => p.id === id);

  /** `def` as page `tabId` can store it: without its references to unsaved
   * presets, which a section that holds nothing else replaces with what it
   * last stored. A query can use one before it's saved, but nothing outside
   * this session could resolve the reference. */
  const storedForm = (tabId: string, def: PageDefinition): PageDefinition => {
    const saved = selectPageTab(get(), tabId)?.saved;
    return withoutPresets(def, isUnsavedPreset, saved ?? emptyDefinition());
  };

  /** Writes `def` as saved source `tabId`'s definition (whichever of a query
   * or a playlist it wraps — `source.update_definition` sorts that out). Once
   * the backend has it, it's the tab's `saved` baseline and the explorer's copy
   * (which is what opening the source again reads); a failure is flagged on the
   * tab, and the error bar has already reported it (`onRpcFailure`). */
  const writeDefinition = async (tabId: string, def: PageDefinition) => {
    // What's written leaves out any preset the backend hasn't got.
    const written = storedForm(tabId, def);
    const definition = pageDefinitionToStored(written);
    const modifiedAt = nowEpoch();
    try {
      await sourceUpdateDefinition({ id: tabId, definition, modifiedAt });
    } catch (err) {
      console.error("source save failed", err);
      editPageTab(tabId, (x) => {
        x.saveFailed = true;
      });
      return;
    }
    editPageTab(tabId, (x) => {
      assignDefinition(x, "saved", written);
      x.saveFailed = false;
    });
    set((s) => {
      const query = s.sources.data.find((q) => q.id === tabId);
      if (query) Object.assign(query, { definition, modifiedAt });
    });
  };

  /** Moves `tabId`'s undo history from `from` across `step` to `to`, its
   * neighbor (`"revert"` to step back, `"apply"` to step forward). A step with
   * no writes lands at once. One with writes sends them through the playlist's
   * write queue first, and lands only once they have: a failure leaves the
   * history where it was. */
  const traverseStep = (
    tabId: string,
    from: UndoHistory<PageDefinition>,
    step: UndoStep<PageDefinition>,
    to: UndoHistory<PageDefinition>,
    direction: "apply" | "revert",
  ) => {
    const writes = step.writes?.[direction];
    if (!writes) {
      landHistory(tabId, to, false);
      return;
    }
    void entryWrites.run(tabId, async () => {
      try {
        await sendPlaylistWrites(writes);
      } catch (err) {
        console.error("playlist write failed", err);
        return;
      }
      // Re-read after the await: the tab may have closed meanwhile. Nothing
      // else moves the history while the write is in flight.
      if (get().pages[tabId]?.undo !== from) return;
      landHistory(tabId, to, true);
    });
  };

  /** Puts `tabId`'s undo history at `history`, and the definition it stands
   * on in force as the working one (which re-runs, and is saved like any other
   * change). `entriesChanged` says the playlist's entries were just written,
   * so the results reload as new rows even if the definition is the same (see
   * "The results after a write" in the playlists spec). */
  const landHistory = (
    tabId: string,
    history: UndoHistory<PageDefinition>,
    entriesChanged: boolean,
  ) => {
    const live = selectPageTab(get(), tabId)?.live;
    const def = history.current;
    const changesDef =
      def !== undefined && live !== undefined && !pageDefsEqual(def, live);
    set((s) => {
      const page = pageDraft(s, tabId);
      page.undo = castDraft(history);
    });
    if (entriesChanged) lastRunSql.delete(tabId);
    if (changesDef) replaceLive(tabId, def);
    else if (entriesChanged) runQuery(tabId);
  };

  /** {@link changeLive} through a mutator of the working definition's
   * sections — the part every page kind shares, and the builders edit. */
  const editLive = (
    tabId: string,
    mutate: (def: Sections) => void,
    run: "now" | "debounced" = "now",
  ) => changeLive(tabId, (t) => mutate(t.live), run);

  /** {@link editLive} for what only a query has (its full-Querydown text): a
   * no-op on any other page. */
  const editQueryLive = (
    tabId: string,
    mutate: (def: QueryDefinition) => void,
    run: "now" | "debounced" = "now",
  ) => {
    if (!selectQueryTab(get(), tabId)) return;
    changeLive(
      tabId,
      (t) => {
        if (t.kind === "query") mutate(t.live);
      },
      run,
    );
  };

  /** {@link changeLive} to a whole new working definition, of the page's own
   * kind. */
  const replaceLive = (tabId: string, def: PageDefinition) =>
    changeLive(tabId, (t) => assignDefinition(t, "live", def), "now");

  /** Makes `preset` the only default for its section on its table, where that
   * section takes just one ({@link hasSingleDefault}), mirroring the backend:
   * whichever other preset was the default stops being it. A built-in can't
   * be written, so one that was the default is recorded as no longer being
   * it: the choices returned, for {@link sendBuiltInDefaults}. */
  const displaceDefault = (
    s: Draft<AppState>,
    preset: Pick<Preset, "id" | "baseTable" | "section">,
  ): BuiltInPresetDefault[] => {
    if (!hasSingleDefault(preset.section)) return [];
    const displaced: BuiltInPresetDefault[] = [];
    for (const other of s.presets) {
      if (
        other.id === preset.id ||
        other.baseTable !== preset.baseTable ||
        other.section !== preset.section
      ) {
        continue;
      }
      if (isBuiltInPresetId(other.id)) {
        if (other.isDefault) {
          displaced.push({ id: other.id, isDefault: false });
          s.builtInPresetDefaults[other.id] = false;
        }
        other.isDefault = false;
        continue;
      }
      other.isDefault = false;
      const save = s.presetSaves[other.id];
      if (save) save.saved.isDefault = false;
    }
    return displaced;
  };

  /** Brings each built-in preset's `isDefault` in line with the user's choices
   * and own defaults (`builtInDefaults`), after a change to either. */
  const settleBuiltInPresets = (s: Draft<AppState>) => {
    const defaults = builtInDefaults(s.presets, s.builtInPresetDefaults);
    for (const preset of s.presets) {
      if (!isBuiltInPresetId(preset.id)) continue;
      const isDefault = defaults.get(preset.id) ?? false;
      if (preset.isDefault !== isDefault) preset.isDefault = isDefault;
    }
  };

  /** Writes the user's `choices` about built-in presets being defaults,
   * already in state, at once: there's nothing to wait for the app to go
   * quiet over. */
  const sendBuiltInDefaults = (choices: readonly BuiltInPresetDefault[]) => {
    if (choices.length === 0) return;
    void presetBuiltInDefaultSet({ defaults: [...choices] }).catch((err) =>
      console.error("built-in preset defaults failed", err),
    );
  };

  /** Makes built-in preset `id` a default, or not, as the user has asked. As
   * a default of a sort or display, it displaces whichever preset was: a
   * built-in by recording that, one of the user's by writing it. */
  const setBuiltInDefault = (id: string, isDefault: boolean) => {
    const before = get().presets;
    let choices: BuiltInPresetDefault[] = [{ id, isDefault }];
    const demoted: string[] = [];
    set((s) => {
      const preset = s.presets.find((p) => p.id === id);
      if (!preset) return;
      s.builtInPresetDefaults[id] = isDefault;
      preset.isDefault = isDefault;
      if (isDefault) {
        choices = [...choices, ...displaceDefault(s, preset)];
        // The user's presets it displaced, as the backend still has them.
        for (const other of before) {
          if (
            other.isDefault &&
            other.id !== id &&
            !isBuiltInPresetId(other.id) &&
            other.baseTable === preset.baseTable &&
            other.section === preset.section &&
            hasSingleDefault(other.section)
          ) {
            demoted.push(other.id);
            s.presetSaves[other.id] ??= {
              saved: castDraft({ ...other }),
              failed: false,
            };
          }
        }
      }
      settleBuiltInPresets(s);
    });
    sendBuiltInDefaults(choices);
    // The backend displaces a default only for one of the user's presets
    // becoming one, so the user's presets this one displaced are written.
    for (const other of demoted) deferPresetSave(other);
  };

  /** Every open page that uses preset `id` and has rows to change: a pristine
   * query's are held back until the user touches it. */
  const presetUserPages = (id: string): string[] =>
    get()
      .tabs.filter(
        (t) =>
          (t.kind === "query" || t.kind === "playlist") &&
          !selectIsPristine(get(), t.id) &&
          usesPreset(t.live, id),
      )
      .map((t) => t.id);

  const presetSaveKey = (id: string) => `preset:${id}`;

  /** Holds the write of saved preset `id` until the app goes quiet, replacing
   * any waiting. */
  const deferPresetSave = (id: string) =>
    saves.defer(presetSaveKey(id), () => writePreset(id));

  /** Writes saved preset `id` as it stands — unless its name is blank, which
   * can't be stored: there, the write waits for the name's next edit. Once the
   * backend has it, what it has is the preset's baseline, and anything the
   * user has changed since is all that's left unacknowledged. */
  const writePreset = async (id: string) => {
    if (isBuiltInPresetId(id)) return;
    const preset = get().presets.find((p) => p.id === id);
    if (!preset) return;
    const name = preset.name.trim();
    if (name === "") return;
    const { definition, filterStrategy, isDefault } = preset;
    const modifiedAt = nowEpoch();
    try {
      await presetUpdate({
        id,
        name,
        definition,
        filterStrategy,
        isDefault,
        modifiedAt,
      });
    } catch (err) {
      console.error("preset update failed", err);
      set((s) => {
        const save = s.presetSaves[id];
        if (save) save.failed = true;
      });
      return;
    }
    set((s) => {
      const now = s.presets.find((p) => p.id === id);
      if (!now) return;
      now.modifiedAt = modifiedAt;
      if (
        now.name.trim() === name &&
        now.definition === definition &&
        now.filterStrategy === filterStrategy &&
        now.isDefault === isDefault
      ) {
        delete s.presetSaves[id];
      } else if (s.presetSaves[id]) {
        s.presetSaves[id] = {
          saved: { ...now, name, definition, filterStrategy, isDefault },
          failed: false,
        };
      }
    });
  };

  /** Creates unsaved preset `id` (named, as the caller has checked) in the
   * backend. Optimistically: it's a saved preset from here on, and back to
   * unsaved if the backend turns it down. The add goes through the same queue
   * as the writes that follow it, so none of those can overtake it. */
  const addUnsavedPreset = (unsaved: Preset) => {
    const { id } = unsaved;
    const now = nowEpoch();
    const preset: Preset = {
      ...unsaved,
      name: unsaved.name.trim(),
      createdAt: now,
      modifiedAt: now,
    };
    let displaced: BuiltInPresetDefault[] = [];
    set((s) => {
      s.unsavedPresets = s.unsavedPresets.filter((p) => p.id !== id);
      s.presets.push(preset);
      if (preset.isDefault) displaced = displaceDefault(s, preset);
      settleBuiltInPresets(s);
      const m = s.structure;
      m.drafts = m.drafts.filter((d) => d !== id);
    });
    sendBuiltInDefaults(displaced);
    const key = presetSaveKey(id);
    saves.defer(key, () =>
      presetAdd(preset).catch((err) => {
        console.error("preset add failed", err);
        saves.cancel(key);
        set((s) => {
          const current = s.presets.find((p) => p.id === id);
          s.presets = s.presets.filter((p) => p.id !== id);
          delete s.presetSaves[id];
          if (current) s.unsavedPresets.push(current);
        });
      }),
    );
    saves.flush(key);
    // The queries using it can store the reference now.
    for (const t of get().tabs) {
      if (
        (t.kind === "query" || t.kind === "playlist") &&
        usesPreset(t.live, id)
      )
        deferSave(t.id);
    }
  };

  /** Drops the unsaved presets nothing can reach any more. One stays while a
   * page uses it, the Data structure page lists it, or an undo or redo could
   * bring it back into a page. */
  const sweepUnsavedPresets = () => {
    const { tabs, pages, structure, unsavedPresets } = get();
    const reachable = (id: string) =>
      structure.drafts.includes(id) ||
      tabs.some((t) => {
        if (t.kind !== "query" && t.kind !== "playlist") return false;
        if (usesPreset(t.live, id)) return true;
        const undo = pages[t.id]?.undo;
        if (!undo) return false;
        const defs = [
          undo.current,
          ...undo.steps.flatMap((step) =>
            step.definition
              ? [step.definition.before, step.definition.after]
              : [],
          ),
        ];
        return defs.some((def) => def !== undefined && usesPreset(def, id));
      });
    if (unsavedPresets.every((p) => reachable(p.id))) return;
    set((s) => {
      s.unsavedPresets = s.unsavedPresets.filter((p) => reachable(p.id));
    });
  };

  /** Page `tabId`'s side of preset `id` having left it: its editor there is
   * closed, and an unsaved preset that was only there goes with it. */
  const forgetPageUse = (tabId: string, id: string) => {
    set((s) => {
      const page = pageDraft(s, tabId);
      page.expandedPresets = page.expandedPresets.filter((p) => p !== id);
    });
    sweepUnsavedPresets();
  };

  /** What `section` of page `tabId` holds with nothing in it. */
  const emptySection = (tabId: string, section: "sort" | "display") =>
    section === "sort" && selectPageTab(get(), tabId)?.kind === "playlist"
      ? playlistOrderContent()
      : { custom: "" };

  /** Takes preset `id` out of `section` of page `tabId`. */
  const removePresetFromPage = (
    tabId: string,
    section: Section,
    id: string,
  ) => {
    const empty = section === "filter" ? null : emptySection(tabId, section);
    editLive(tabId, (def) => {
      if (section === "filter") {
        def.filter.presets = def.filter.presets.filter((p) => p !== id);
      } else if (empty) {
        def[section] = empty;
      }
    });
    forgetPageUse(tabId, id);
  };

  /** A new, blank, unsaved preset. */
  const blankPreset = (baseTable: string, section: Section): Preset => {
    const now = nowEpoch();
    return {
      id: newUuid(),
      name: "",
      baseTable,
      section,
      definition: "",
      filterStrategy: "querydown",
      isDefault: false,
      createdAt: now,
      modifiedAt: now,
    };
  };

  /** Lists `preset`, unsaved, at the top of its section on the Data structure
   * page, with the tree open down to it and its editor open. */
  const addManagerDraft = (preset: Preset) =>
    set((s) => {
      s.unsavedPresets.push(preset);
      const m = s.structure;
      for (const item of presetSectionPath(
        preset.baseTable,
        asSection(preset.section),
      )) {
        m.expanded[item] = true;
      }
      m.drafts.push(preset.id);
      m.expanded[presetItemId(preset.id)] = true;
      m.listedNames[preset.id] = "";
    });

  /** Notes the name of every open preset that has none noted, as the name it's
   * listed by (`StructureState.listedNames`): one restored open from a previous
   * visit, which never went through `toggleManagedPreset`. */
  const noteListedNames = (s: Draft<AppState>) => {
    const m = s.structure;
    for (const preset of [...s.presets, ...s.unsavedPresets]) {
      if (
        m.expanded[presetItemId(preset.id)] &&
        m.listedNames[preset.id] === undefined
      ) {
        m.listedNames[preset.id] = preset.name;
      }
    }
  };

  // Only the latest request for the tables' statistics lands.
  let summariesToken = 0;

  /** Closes the tab `id`, dropping its cached state and selecting the tab
   * below it in the stack (`AppState.tabHistory`).
   * Standalone (not just an object method) so backend actions like delete can
   * reuse it. Kind-agnostic: a settings tab simply has no page to drop. */
  const closeTab = (id: string) => {
    set((s) => {
      const idx = s.tabs.findIndex((t) => t.id === id);
      if (idx === -1) return;
      s.tabs.splice(idx, 1);
      delete s.pages[id];
      if (id === STRUCTURE_TAB_ID) {
        // What was being written on the page is its tab's: its new presets and
        // the prelude's unsaved text go with it. Which items are open stays —
        // that's how the tree comes back — but a preset reopened later is
        // listed under the name it has by then.
        const m = s.structure;
        for (const draft of m.drafts) delete m.expanded[presetItemId(draft)];
        m.drafts = [];
        m.listedNames = {};
        m.reveal = null;
        noteListedNames(s);
        s.preludeDraft = null;
        // And its statistics are read afresh the next time it opens.
        s.tableSummaries = { status: "idle", data: [] };
      }
      s.tabHistory = s.tabHistory.filter((h) => h !== id);
      if (s.activeTabId === id) {
        // Select the next tab down the stack — the one the user was on before
        // this — or clear.
        s.activeTabId = s.tabHistory.find((h) => h !== id) ?? null;
      }
      // Playback outlives its source tab (what followed its tracks was read
      // already), and so does the queue, but there's no longer anywhere for
      // "Locate" to go.
      for (const track of tracksFrom(s, id)) {
        track.sourceTabId = null;
        track.rowIndex = null;
      }
    });
    // A read of the tables' statistics still on its way has no page to land on.
    if (id === STRUCTURE_TAB_ID) summariesToken++;
    sweepUnsavedPresets();
    // There's nothing left to wait for: no more edits are coming to fold into
    // a closed tab's save.
    saves.flush(id);
    autoRun.delete(id);
    cancelScheduledRun(id);
    cancelSettle(id);
    runTokens.delete(id);
    landedTokens.delete(id);
    lastRunSql.delete(id);
    lastAttachmentColumns.delete(id);
    rearranged.delete(id);
    locateHints.delete(id);
    sweptSelections.delete(id);
  };

  /** Opens saved source `source` in a tab — a query tab, or a playlist tab
   * for a playlist — and makes it the active tab. A source already open is
   * only made active. A new tab goes in at `index` in the tab bar, or at the
   * end without one. */
  const deleteSource = (id: string, kind: Source["kind"]) => {
    const persisted =
      selectQueryTab(get(), id)?.persisted ??
      get().sources.data.some((q) => q.id === id);
    const playlistId = kind === "playlist" ? playlistIdOf(id) : undefined;
    set((s) => {
      s.sources.data = s.sources.data.filter((q) => q.id !== id);
    });
    // Its pending edits would only be written to a source that's gone.
    saves.cancel(id);
    // Already gone from the list (above); only a failure needs the
    // backend's copy back.
    const restore = (err: unknown) => {
      console.error(`${kind} delete failed`, err);
      void actions.loadSources();
    };
    if (playlistId !== undefined) {
      // Its entries first, as `dml`'s reference checks require — all of
      // them, read once every write already queued to them has landed.
      void entryWrites
        .run(id, async () => {
          const entries = await fetchPlaylistEntries(playlistId);
          await sendPlaylistWrites(
            deletePlaylistWrites(
              { sourceId: id, playlistId },
              entries.map((e) => e.id),
            ),
          );
        })
        .catch(restore);
    } else if (persisted) {
      // An unsaved query has no backend record to delete — just its tab.
      void queryDelete({ id }).catch(restore);
    }
    closeTab(id);
  };

  const openSource = (
    source: Parameters<AppActions["openTab"]>[0],
    index?: number,
  ) => {
    set((s) => {
      if (!s.tabs.some((t) => t.id === source.id)) {
        const at = index ?? s.tabs.length;
        if (source.kind === "playlist" && source.playlistId) {
          const saved = playlistDefinitionFromStored(source.definition);
          s.tabs.splice(at, 0, {
            kind: "playlist",
            id: source.id,
            playlistId: source.playlistId,
            name: source.name,
            saved,
            live: structuredClone(saved),
            saveFailed: false,
          });
        } else {
          const saved = definitionFromStored(source.definition);
          s.tabs.splice(at, 0, {
            kind: "query",
            id: source.id,
            name: source.name,
            saved,
            live: cloneDefinition(saved),
            persisted: true,
            saveFailed: false,
            folder: null,
          });
        }
      }
      s.activeTabId = source.id;
    });
  };

  /** Opens `def` in a new unsaved query tab, and makes it the active tab. It
   * goes in at `index` in the tab bar, or at the end without one; saving it
   * puts it in `folder`. It's nameless unless given a `name`, which it keeps
   * when it's saved. */
  const openUnsavedTab = (
    def: QueryDefinition,
    {
      index,
      folder = null,
      pristine = false,
      name = "",
    }: {
      index?: number;
      folder?: string | null;
      pristine?: boolean;
      name?: string;
    } = {},
  ) => {
    const newId = newUuid();
    set((s) => {
      s.tabs.splice(index ?? s.tabs.length, 0, {
        kind: "query",
        id: newId,
        name,
        saved: cloneDefinition(def),
        live: def,
        persisted: false,
        saveFailed: false,
        folder,
        ...(pristine && { pristine }),
      });
      s.activeTabId = newId;
    });
    return newId;
  };

  /** Opens the records `query` finds in a new unsaved query tab to the right of
   * `besideTabId`, named `name`, and returns its id. */
  const openRecords = (
    besideTabId: string,
    query: RecordQuery,
    name: string | undefined,
  ): string => {
    // Seeded from the table's defaults only for the display: the filter and
    // sort have to be exactly `query`'s, or the tab would show other records,
    // or show them in another order, than the ones it was opened on.
    const def = definitionForBase(query.base, get().presets);
    def.filter = { custom: query.filter, presets: [] };
    def.sort = { custom: query.sort };
    if (!("preset" in def.display)) def.display = { custom: query.display };
    const beside = get().tabs.findIndex((t) => t.id === besideTabId);
    return openUnsavedTab(def, {
      index: beside === -1 ? undefined : beside + 1,
      name,
    });
  };

  /** Names the new tab `tabId`, which lists the `listed` records related to
   * `records` (of `table`), for the one record they are — "Pink Floyd: albums"
   * — once that record's description has been read. Does nothing for several
   * records, or one with nothing to describe it. The tab has been named
   * "albums" meanwhile, and keeps whatever the user has renamed it to. */
  const nameTabForRecord = (
    tabId: string,
    table: string,
    records: readonly RecordRef[],
    listed: string,
  ) => {
    const { schema } = get();
    const columns = textColumns(schema.allTables.find((t) => t.name === table));
    if (records.length !== 1 || columns.length === 0) return;
    if (schema.json === undefined) return;
    const initial = relatedRecordsTabName(listed, undefined);
    void runRecordQuery(
      descriptorQuery(schema.allTables, table, columns, records[0].key),
      schema.json,
    )
      .then((rows) => {
        const descriptor = recordDescriptor(
          columns.map((column, i) => ({
            column,
            value: rows[0]?.[i] ?? null,
          })),
        );
        const t = selectQueryTab(get(), tabId);
        if (!descriptor || !t || t.persisted || t.name !== initial) return;
        editQueryTab(tabId, (x) => {
          x.name = relatedRecordsTabName(listed, descriptor);
        });
      })
      .catch((err) => console.error("record description failed", err));
  };

  /** Opens a new, blank query of every track, to be saved into `folder`: its
   * filter builder open and asking for the caret, and its rows held back until
   * the user touches it (`QueryTab.pristine`). */
  const openNewQuery = (folder: string | null) => {
    const id = openUnsavedTab(definitionForBase("track", get().presets), {
      folder,
      pristine: true,
    });
    actions.focusBuilderSection(id, "filter");
  };

  /** Whether `preset.list` has answered yet, this session. */
  let presetsListed = false;

  /** Gives each new query that was opened before the presets were listed its
   * base table's default presets, as if they'd been there when it opened:
   * "New query" doesn't wait for them, so {@link openNewQuery} may have seeded
   * it from none. Only a query the user hasn't touched (`QueryTab.pristine`)
   * that still holds the bare definition for its base, so nothing they chose
   * is overwritten. An unsaved one's baseline moves with it, so it doesn't
   * read as changed; a saved one saves the defaults as it would an edit. */
  const seedPristineDefaults = (s: Draft<AppState>): string[] => {
    const seeded: string[] = [];
    for (const t of s.tabs) {
      if (t.kind !== "query" || !t.pristine) continue;
      if (!defsEqual(t.live, definitionForBase(t.live.base, []))) continue;
      const def = definitionForBase(t.live.base, s.presets);
      if (defsEqual(def, t.live)) continue;
      t.live = castDraft(def);
      if (!t.persisted) t.saved = castDraft(cloneDefinition(def));
      seeded.push(t.id);
    }
    return seeded;
  };

  // ── Writing to a result row ─────────────────────────────────────────────────
  //
  // Every write the app makes is made *from* a row: the play log as a track
  // finishes, the record editor's save. `query/rowDml.ts` runs the request and
  // re-reads that one row; this half finds the row, and puts the answer back.

  /** Re-points a tab's stored result at a re-read row — in place.
   *
   * In place, rather than as a fresh result object, because a new result is the
   * signal for a whole new run: the grid resets its scroll position and drops
   * its hover when it gets one, and the selection, the lineage mapping and the
   * playing row's index are all cleared alongside it (see `setTabResult`). None
   * of that should happen because one row's data changed. `QueryResult` is
   * never drafted by Immer (a class instance with no `[immerable]` marker), so
   * `patchRow` mutates it directly; the repaint is asked for separately,
   * through `rowPatch`.
   *
   * The row is left alone when the re-read's projection doesn't line up with
   * this result's (a different column count means a different query — see
   * `QueryResult.patchRow`) or when the tab has been re-run since the write,
   * which replaced the rows this one belonged to. */
  const patchRow = (
    tabId: string,
    index: number,
    table: arrow.Table,
    from: number,
    token: number | undefined,
  ) => {
    if (runTokens.get(tabId) !== token) return;
    const result = get().pages[tabId]?.result;
    if (!result || index < 0 || index >= result.rowCount) return;
    if (!result.patchRow(index, table, from)) return;
    set((s) => {
      s.rowPatch = { tabId, row: index, seq: ++rowPatchSeq };
    });
  };

  /** Runs a DML request in the context of the result rows it was made from: the
   * write goes through the API, then each of those rows is re-read and patched
   * in. Rejects only when the write itself failed (a refresh that can't be done
   * leaves its row as it was — see `query/rowDml.ts`). */
  const runDmlForRows = async (
    operations: DmlOperation[],
    rows: readonly { tabId: string; index: number }[],
  ): Promise<DmlResult> => {
    // Both the contexts and the run tokens are read *before* the request: they
    // describe the rows as they are now, which is what the answer will be about.
    // A row with no context of its own is simply not refreshed.
    const targets = rows.flatMap((row) => {
      const context = selectRowContext(get(), row.tabId, row.index);
      return context ? [{ row, context, token: runTokens.get(row.tabId) }] : [];
    });
    const outcome = await runRowDml(
      operations,
      targets.map((target) => target.context),
    );
    targets.forEach((target, i) => {
      const location = outcome.rows[i];
      if (!location) return;
      patchRow(
        target.row.tabId,
        target.row.index,
        location.table,
        location.row,
        target.token,
      );
    });
    return outcome.result;
  };

  // ── Deleting records ────────────────────────────────────────────────────────

  // The deletion the "Delete records" dialog is on: the records asked for,
  // the planner (which keeps what it has loaded from one plan to the next, so
  // that changing a choice asks only for what the choice newly reaches) and
  // the plan in force, once one has landed for the choices as they stand.
  // Non-reactive: the dialog shows the plan's outline, which is in state.
  let deletion:
    | {
        table: string;
        keys: readonly RecordKey[];
        planner: DeletePlanner;
        plan: DeletePlan | undefined;
        /** The folders the plan in force would leave behind. */
        folders: readonly LeftoverFolder[];
        /** The last folders asked for, by the files they were asked for:
         * most choices don't change which files go. */
        foldersFor?: { files: string; folders: Promise<LeftoverFolder[]> };
        /** What ignoring an album needs, by album id, read the first time a
         * plan that ignores it takes it. */
        ignoreInfo: Map<string, AlbumToIgnore>;
        /** The albums the plan in force ignores, and what's recorded of
         * them. */
        ignoring?: { albums: readonly string[]; info: IgnoreInfo };
      }
    | undefined;
  let deletionToken = 0;

  /** A planner over the schema as it stands: every schema's tables, since
   * what refers to a record can be in any of them (a playlist's entries, in
   * `app`, refer to tracks). */
  const deletePlanner = (): DeletePlanner => {
    const { json, allTables } = get().schema;
    return createDeletePlanner(
      allTables,
      json === undefined ? [] : parseRelationships(json),
      loadPlanRows,
    );
  };

  /** Works out the deletion under the dialog's choices as they stand. A plan
   * for choices that have changed since it was asked for is dropped. `error`
   * stays on show while it's worked out, and after. */
  const planDeletion = (error: string | null = null) => {
    const session = deletion;
    const pending = get().recordDelete;
    if (!session || !pending) return;
    const token = ++deletionToken;
    const current = () => deletion === session && deletionToken === token;
    session.plan = undefined;
    set((s) => {
      if (!s.recordDelete) return;
      s.recordDelete.status = "planning";
      s.recordDelete.error = error;
    });
    /** What ignoring `albums` needs, read for those not read before. */
    const ignoreInfo = async (albums: readonly string[]) => {
      const known = session.ignoreInfo;
      const missing = albums.filter((album) => !known.has(album));
      if (missing.length > 0) {
        for (const [album, info] of await loadIgnoreInfo(missing, loadSqlRows))
          known.set(album, info);
      }
      return known;
    };
    let ignoring: { albums: readonly string[]; info: IgnoreInfo } | undefined;
    void session.planner
      .plan(session.table, session.keys, pending.choices)
      .then(async (plan) => {
        // Ignoring the albums the deletion takes: their artists, which the
        // new records refer to, aren't orphans after all, so the plan is
        // worked out again sparing them. (The planner has loaded what it
        // needs by now, so that asks the database little or nothing.)
        if (!pending.canIgnore || !pending.ignore) return plan;
        const albums = albumsToIgnore(plan);
        if (albums.length === 0) return plan;
        const spared = await session.planner.plan(
          session.table,
          session.keys,
          pending.choices,
          { spare: ignoreSpare(await ignoreInfo(albums)) },
        );
        const ignored = albumsToIgnore(spared);
        ignoring = { albums: ignored, info: await ignoreInfo(ignored) };
        return spared;
      })
      .then(async (plan) => {
        const files = audioFileIds(plan);
        if (files.length === 0) return { plan, folders: [] };
        const key = files.join();
        if (session.foldersFor?.files !== key) {
          session.foldersFor = {
            files: key,
            folders: collectionLeftoverFolders({ fileIds: files }),
          };
        }
        try {
          return { plan, folders: await session.foldersFor.folders };
        } catch (err) {
          // Asked again next time, rather than failing for good.
          if (session.foldersFor?.files === key) session.foldersFor = undefined;
          throw err;
        }
      })
      .then(
        ({ plan, folders }) => {
          if (!current()) return;
          session.plan = plan;
          session.folders = folders;
          session.ignoring = ignoring;
          set((s) => {
            if (!s.recordDelete) return;
            s.recordDelete.summary = castDraft(plan.summary);
            s.recordDelete.leftoverFolders = castDraft(folders);
            s.recordDelete.status = "ready";
          });
        },
        (err: unknown) => {
          if (!current()) return;
          console.error("delete plan failed", err);
          set((s) => {
            if (!s.recordDelete) return;
            s.recordDelete.status = "ready";
            s.recordDelete.error = describeError(err);
          });
        },
      );
  };

  /** Reloads what the app holds of `tables`, which this device has just
   * written to: its own writes aren't echoed back to it as live updates, so
   * the lists of a table with a topic would otherwise stay as they were until
   * a refresh (a playlist renamed from the record editor, still under its old
   * name in the explorer). */
  const reloadWrittenTables = (tables: Iterable<string>) => {
    for (const topic of tableTopics(tables)) {
      if (topic === "sources") actions.refetchSources();
      else void refreshTopic(topic, () => false);
    }
  };

  /** What follows a deletion made from page `tabId`, which ignored `ignored`
   * albums: the page reloads, and what the app holds of the deleted records
   * goes. */
  const afterRecordDelete = (
    tabId: string,
    plan: DeletePlan,
    ignored: number,
  ) => {
    const s = get();
    showToast(deletedToast(plan.summary.table, plan.summary.found, ignored));

    // A deleted track can't be played: its stream is gone with its record,
    // and a play of it would be logged against nothing.
    const tracks = new Set(
      (plan.deleted.get("track") ?? []).flatMap(
        (key) => key.find((part) => part.column === "id")?.value ?? [],
      ),
    );
    if (tracks.size > 0) {
      const queue = dequeue(s.queuedTracks, [...tracks]);
      if (queue.length !== s.queuedTracks.length) setQueue(queue);
      if (s.currentTrack && tracks.has(s.currentTrack.id)) clearNowPlaying();
    }

    // The lists the app holds of what was deleted.
    reloadWrittenTables(plan.deleted.keys());

    // The rows were chosen by where they were, and where they were is about
    // to hold other records. With nothing selected, an open record editor
    // closes: it was on what's gone.
    if (!selectPageTab(get(), tabId)) return;
    set((d) => {
      const page = d.pages[tabId];
      if (!page) return;
      delete page.selection;
      page.multiSelect = false;
      page.rangeSelect = false;
    });
    // The same query, so the rows land as a refresh, which keeps the place
    // in them.
    runQuery(tabId);
  };

  // ── Playback ────────────────────────────────────────────────────────────────

  // ── Log ─────────────────────────────────────────────────────────────────────

  // Entries are written to storage in batches: playback writes one every few
  // seconds while the page is hidden, and the whole log is rewritten each
  // time. `flushLog` writes at once, for a page about to stop running.
  let logSaveTimer: ReturnType<typeof setTimeout> | undefined;
  let logDirty = false;
  let logSeq = get().logEntries.at(-1)?.id ?? 0;
  /** How long an entry may wait in memory before the log is saved. */
  const LOG_SAVE_DELAY_MS = 5000;

  const saveLog = () => {
    clearTimeout(logSaveTimer);
    logSaveTimer = undefined;
    if (!logDirty) return;
    logDirty = false;
    saveLogEntries(env.storage, get().logEntries);
  };

  const addLogEntry = (
    source: LogSource,
    message: string,
    details?: readonly string[],
  ) => {
    if (!get().logging) return;
    const entry: LogEntry = {
      id: ++logSeq,
      time: Date.now(),
      source,
      message,
      ...(details && details.length > 0 && { details: [...details] }),
    };
    set((s) => {
      s.logEntries.push(castDraft(entry));
      const excess = s.logEntries.length - MAX_LOG_ENTRIES;
      if (excess > 0) s.logEntries.splice(0, excess);
    });
    logDirty = true;
    logSaveTimer ??= setTimeout(saveLog, LOG_SAVE_DELAY_MS);
  };

  /** The log, for code outside the store (the audio engine). */
  const logger: Logger = {
    get enabled() {
      return get().logging;
    },
    add: addLogEntry,
  };

  // The audio engine, built on the first play so a session that never plays
  // anything creates no <audio> element and claims no OS media session.
  let audio: Player | undefined;

  // The timeline manager, and the stretches of their files that tracks are
  // (see `./timeline.ts`). What it needs of the playback helpers below is
  // only called once they exist.
  const timeline = createTimelineActions({
    store,
    player: () => audio,
    syncTransport: () => syncTransport(),
    loadMetadata: (id) => loadMetadata(id),
    refreshPage: (tabId) => {
      if (selectPageTab(get(), tabId)) runQuery(tabId);
    },
    showToast,
    newId: newUuid,
  });
  // Whether the app or the onboarding page shows, and the collection's first
  // scan (see `./onboarding.ts`).
  const onboarding = createOnboardingActions({
    store,
    startFresh: () => env.startFresh(),
  });
  const engine = (): Player =>
    (audio ??= env.createPlayer(
      {
        onTrackChange: (id, step) => reconcileTrackChange(id, step),
        onPlayCompleted: (id) => logPlay(id),
        onQueueDry: () => clearNowPlaying(),
        onTransport: () => syncTransport(),
        onStreamRequest: () => saves.touch(),
      },
      () => get().audioQuality,
      logger,
      (id) => timeline.regionOf(id),
    ));

  // The play order is the store's, and the engine only follows it: the
  // playing track, the queued tracks, and then the tracks the last of those
  // (or, with nothing queued, the playing one) is followed by in its tab's
  // rows. "Previous" goes back up the playing track's rows.
  //
  // That last stretch — what follows the play order's last track — as it
  // was last read from the rows. Kept, not re-read every time, because those
  // rows can be gone (their tab closed, or re-running), and playback goes on
  // through what followed all the same. Non-reactive.
  let continuation: string[] = [];

  /** The play order around the playing track, in the engine's terms: the
   * tracks "previous" goes back through (nearest last; `null` when the
   * playing track's row is unknown, which leaves them as they are), and the
   * tracks still to come. Re-reads {@link continuation} from the rows, when
   * its track's row is known. */
  const playOrder = (): {
    preceding: string[] | null;
    upcoming: string[];
  } => {
    const s = get();
    const ct = s.currentTrack;
    const last = s.queuedTracks.at(-1) ?? ct;
    if (last?.sourceTabId != null && last.rowIndex !== null) {
      continuation = selectQueueAround(
        s,
        last.sourceTabId,
        last.rowIndex,
      ).upcoming;
    }
    const preceding =
      ct?.sourceTabId != null && ct.rowIndex !== null
        ? selectQueueAround(s, ct.sourceTabId, ct.rowIndex).preceding
        : null;
    const upcoming = [
      ...s.queuedTracks.map((track) => track.id),
      ...continuation,
    ];
    return { preceding, upcoming };
  };

  /** Hands the engine the play order as it stands, after anything that moves
   * it: the queue changing, the tracks' rows moving, a track change. */
  const syncQueue = () => {
    if (!audio || !get().currentTrack) return;
    const { preceding, upcoming } = playOrder();
    audio.updateQueue(preceding, upcoming);
  };

  /** Replaces the queue with `queue`, and the play order with it. */
  const setQueue = (queue: readonly QueuedTrack[]) => {
    set((s) => {
      s.queuedTracks = castDraft(queue);
    });
    syncQueue();
  };

  /** Mirrors the engine's transport state into the store for the bar to render.
   * The engine stays the source of truth; this is a projection of it. */
  const syncTransport = () => {
    if (!audio) return;
    const player = audio;
    // The ranges as they were, while they are, so the timeline isn't handed a
    // new array on every tick.
    const was = get().playback.buffered;
    const now = player.buffered;
    const buffered = sameRanges(was, now) ? was : now;
    set((s) => {
      s.playback = {
        playing: player.isPlaying,
        position: player.position,
        duration: player.duration,
        hasNext: player.hasNext,
        loading: player.loading,
        buffered: castDraft(buffered),
        error: player.error,
      };
    });
  };

  /** Logs a completed play of `trackId`, against the row it's playing from when
   * that row is still on screen — so the play count in it (and anything else the
   * query derives from the log) moves with the log.
   *
   * The engine reports the completed play *before* it advances, so the bar's
   * track is still this one; an id that has somehow moved on is looked up in the
   * rows instead. Fire-and-forget either way: this runs from media events that
   * can fire while the app is backgrounded, and a failed insert must never
   * interrupt playback. */
  const logPlay = (trackId: string) => {
    const ct = get().currentTrack;
    const source = ct?.sourceTabId ?? null;
    const index =
      source === null
        ? null
        : ct?.id === trackId
          ? ct.rowIndex
          : selectLocateRow(get(), source, trackId);
    void runDmlForRows(
      [playInsert(trackId)],
      source !== null && index !== null ? [{ tabId: source, index }] : [],
    ).catch((err) => console.error("play log failed", err));
  };

  /** The rating vocabulary, loading it first if it isn't yet; `undefined` when
   * it can't be had (no schema yet, or the load failed). The commands that
   * rate don't have a menu to have raised the load. */
  const ensureRatings = async (): Promise<readonly Rating[] | undefined> => {
    if (get().ratings.status !== "ready") {
      const schemaJson = get().schema.json;
      if (schemaJson === undefined) return undefined;
      try {
        const data = await fetchRatings(schemaJson);
        set((draft) => {
          draft.ratings = { status: "ready", data: castDraft(data) };
        });
      } catch (err) {
        console.error("rating list failed", err);
        return undefined;
      }
    }
    return get().ratings.data;
  };

  /** Looks up the most common rating and hands it to `then`; a lookup that
   * fails (or finds no rated track) is reported and does nothing. */
  const withMostCommonRating = async (
    then: (ratingId: string) => void,
  ): Promise<void> => {
    const schemaJson = get().schema.json;
    if (schemaJson === undefined) return;
    try {
      const ratingId = await fetchMostCommonRatingId(schemaJson);
      if (ratingId !== undefined) then(ratingId);
    } catch (err) {
      console.error("most common rating lookup failed", err);
    }
  };

  /** Gives the playing track `ratingId`, against the row it's playing from when
   * that row is still on screen, so the row shows the new rating. */
  const ratePlayingTrack = (trackId: string, ratingId: string) => {
    const ct = get().currentTrack;
    const source = ct?.sourceTabId ?? null;
    const index =
      source === null
        ? null
        : ct?.id === trackId && ct.rowIndex !== null
          ? ct.rowIndex
          : selectLocateRow(get(), source, trackId);
    void runDmlForRows(
      ratingUpdates([[{ column: "id", value: trackId }]], ratingId),
      source !== null && index !== null ? [{ tabId: source, index }] : [],
    ).catch((err) => console.error("rating update failed", err));
  };

  /** Counts the "Find cover art" dialog's openings ({@link CoverSearch.run}). */
  let coverSearchRuns = 0;

  /** Fetches the track's title/artists/duration, then fills them into the bar
   * and hands them to the engine (the OS media session, and the length a
   * transcoded stream lacks) — but only while that track is still the current
   * one, so a fetch overtaken by an auto-advance is discarded. */
  const loadMetadata = async (id: string) => {
    const meta = await fetchTrackMetadata(id);
    if (!meta || get().currentTrack?.id !== id) return;
    set((s) => {
      if (s.currentTrack) {
        s.currentTrack.title = meta.title;
        s.currentTrack.artists = meta.artists;
        s.currentTrack.cover = meta.cover;
        s.currentTrack.album = meta.album;
      }
    });
    // The stretch of its file the track is, as it stands now: what the engine
    // was going by may be from before an edit made somewhere else.
    timeline.noteRegion(id, meta.region);
    audio?.setMetadata(
      meta.title,
      meta.artists.length > 0 ? meta.artists.join(", ") : null,
      meta.duration,
    );
  };

  /** Records a play against `tabId`'s saved source (bumps `last_play`) — a
   * query's or a playlist's. Skipped for an unsaved query, which has no backend
   * row yet. */
  const recordQueryPlay = (tabId: string) => {
    if (!selectIsPersisted(get(), tabId)) return;
    void sourceRecordPlay({ id: tabId, lastPlay: nowEpoch() }).catch((err) =>
      console.error("record play failed", err),
    );
  };

  /** Folds a track change that originated in the engine (an auto-advance when a
   * track ended, or a lock-screen / headset skip) into the bar: swaps the track,
   * re-locates its row, refetches metadata, and records the play. A step
   * forward onto the first queued track takes it off the queue, and its tab
   * becomes the one playback goes on from. */
  const reconcileTrackChange = (newId: string, step: TrackStep) => {
    const s = get();
    const ct = s.currentTrack;
    if (ct === null) return;
    const head = s.queuedTracks[0];
    if (step === "next" && head?.id === newId) {
      set((d) => {
        d.queuedTracks = castDraft(s.queuedTracks.slice(1));
        d.currentTrack = {
          ...head,
          title: null,
          artists: [],
          cover: d.currentTrack?.cover ?? null,
        };
      });
    } else {
      // Along the rows, onto the row beside the one it left — wherever else
      // the track is listed.
      const source = ct.sourceTabId;
      const dir = step === "next" ? 1 : -1;
      const rowIndex =
        source === null
          ? null
          : ((ct.rowIndex === null
              ? null
              : selectRowNear(s, source, newId, ct.rowIndex + dir, dir)) ??
            selectLocateRow(s, source, newId));
      // What follows the playing track moves with it, for when it can't be
      // read again from rows that have gone.
      if (s.queuedTracks.length === 0) {
        if (step === "previous") continuation = [ct.id, ...continuation];
        else if (continuation[0] === newId)
          continuation = continuation.slice(1);
      }
      set((d) => {
        if (!d.currentTrack) return;
        d.currentTrack.id = newId;
        d.currentTrack.rowIndex = rowIndex;
        d.currentTrack.title = null;
        d.currentTrack.artists = [];
      });
    }
    syncQueue();
    void loadMetadata(newId);
    const source = get().currentTrack?.sourceTabId ?? null;
    if (source !== null) recordQueryPlay(source);
    syncTransport();
  };

  /** Tears down playback and empties the bar. The timeline manager, which is
   * the playing track's, goes with it. */
  const clearNowPlaying = () => {
    timeline.dropTimeline();
    audio?.stop();
    continuation = [];
    set((s) => {
      s.currentTrack = null;
    });
    syncTransport();
  };

  const playRow = (tabId: string, index: number) => {
    const id = selectTrackIdAt(get(), tabId, index);
    if (id === undefined) return;
    // The timeline manager is the playing track's, which this replaces.
    timeline.dropTimeline();
    void actions.loadTrackRegions();
    // Playing a queued track is its turn come early.
    const queued = get().queuedTracks;
    const rest = dequeue(queued, [id]);
    set((s) => {
      s.currentTrack = {
        sourceTabId: tabId,
        id,
        rowIndex: index,
        title: null,
        artists: [],
        cover: s.currentTrack?.cover ?? null,
      };
      if (rest.length !== queued.length) s.queuedTracks = castDraft(rest);
    });
    const { preceding, upcoming } = playOrder();
    engine().setQueue(preceding ?? [], id, upcoming);
    syncTransport();
    void loadMetadata(id);
    recordQueryPlay(tabId);
  };

  const playTrackAlone = (id: string) => {
    timeline.dropTimeline();
    void actions.loadTrackRegions();
    const queued = get().queuedTracks;
    const rest = dequeue(queued, [id]);
    // No rows go on after it.
    continuation = [];
    set((s) => {
      s.currentTrack = {
        sourceTabId: null,
        id,
        rowIndex: null,
        title: null,
        artists: [],
        cover: s.currentTrack?.cover ?? null,
      };
      if (rest.length !== queued.length) s.queuedTracks = castDraft(rest);
    });
    const { preceding, upcoming } = playOrder();
    engine().setQueue(preceding ?? [], id, upcoming);
    syncTransport();
    void loadMetadata(id);
  };

  // ── The global search ───────────────────────────────────────────────────────

  /** The pending search after a keystroke, until typing settles. */
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  /** Each kind's latest search: only it may write that kind's results, since
   * typing outruns the network and an earlier search answering late mustn't
   * replace a later one's answer. Bumped on close, too, so nothing from a
   * closed search lands in the next. */
  const searchRuns: Record<SearchKind, number> = {
    artist: 0,
    album: 0,
    track: 0,
  };

  const cancelSearchTimer = () => {
    if (searchTimer !== undefined) clearTimeout(searchTimer);
    searchTimer = undefined;
  };

  /** Searches `kind` for what's typed, on its current page. `withCount` counts
   * its results in all too, which a turn of the page doesn't change. */
  const searchKind = async (kind: SearchKind, withCount: boolean) => {
    const mine = ++searchRuns[kind];
    const search = get().globalSearch;
    if (!search) return;
    const { strategy } = search;
    const filter = searchFilter(kind, search.text, strategy);
    // Querydown reads as it would on a query page, under the prelude.
    const under = (query: RecordQuery) =>
      underSearchDefinitions(query, strategy, selectPreludeText(get()));
    const { page } = search.sections[kind];
    const size = searchPageSize(get().globalSearchScope);
    const { json, tables } = get().schema;
    // A library without the table has nothing to find in it.
    if (json === undefined || !tables.some((t) => t.name === kind)) {
      set((s) => {
        const section = s.globalSearch?.sections[kind];
        if (!section) return;
        section.status = json === undefined ? "loading" : "ready";
        section.hits = [];
        section.total = 0;
      });
      return;
    }
    set((s) => {
      const section = s.globalSearch?.sections[kind];
      if (section) section.status = "loading";
    });
    try {
      const [rows, total] = await Promise.all([
        runRecordQuery(under(searchQuery(kind, filter, page, size)), json),
        withCount
          ? runRecordQuery(under(countQuery(kind, filter)), json).then(
              countFromRows,
            )
          : undefined,
      ]);
      if (searchRuns[kind] !== mine) return;
      set((s) => {
        const section = s.globalSearch?.sections[kind];
        if (!section) return;
        section.status = "ready";
        section.hits = castDraft(hitsFromRows(kind, rows));
        if (total !== undefined) section.total = total;
        section.error = null;
      });
    } catch (err) {
      if (searchRuns[kind] !== mine) return;
      // Querydown the user is still typing fails as a matter of course; the
      // section says why.
      if (strategy !== "querydown") {
        console.error(`global search of ${kind} failed`, err);
      }
      set((s) => {
        const section = s.globalSearch?.sections[kind];
        if (!section) return;
        section.status = "error";
        section.hits = [];
        section.total = 0;
        section.error =
          compileErrorReason(err) ??
          (err instanceof Error ? err.message : String(err));
      });
    }
  };

  /** Searches every kind the scope shows, from scratch: what's typed may have
   * changed, or the page size. With nothing typed, each is back to idle. */
  const runGlobalSearch = () => {
    cancelSearchTimer();
    const search = get().globalSearch;
    if (!search) return;
    if (!searchesFor(search.text)) {
      for (const kind of SEARCH_KINDS) searchRuns[kind]++;
      set((s) => {
        if (s.globalSearch) {
          s.globalSearch.sections = castDraft(emptySearchSections());
        }
      });
      return;
    }
    for (const kind of kindsIn(get().globalSearchScope)) {
      void searchKind(kind, true);
    }
  };

  /** Back to the first page of every kind, with nothing highlighted beyond
   * the first result and no artist's ways out. */
  const resetSearchPlace = (search: Draft<GlobalSearch>) => {
    for (const kind of SEARCH_KINDS) search.sections[kind].page = 0;
    search.highlight = 0;
    search.revealed = null;
  };

  // ── The record editor (a sidebar within the query page) ────────────────────

  /** Replaces `tabId`'s sidebar contents wholesale — an empty `records` closes
   * it, same as `closeRecordEditor`. A plain assignment: Immer produces a fresh
   * reference for the changed leaf on its own, so re-pointing the editor (or
   * narrowing/widening a bulk selection) already reads as a swap, not a patch.
   *
   * Each record appears once, however many selected rows carry it: several
   * tracks of one album identify that album over and over, and the editor is on
   * one album, not on three copies of it. */
  /** `records`, each taken once. */
  const distinctRecords = (records: readonly RecordRef[]): RecordRef[] => {
    const distinct: RecordRef[] = [];
    for (const record of records) {
      if (!distinct.some((seen) => sameRecord(seen, record))) {
        distinct.push(record);
      }
    }
    return distinct;
  };

  const setRecordEditorRecords = (
    tabId: string,
    table: string,
    records: readonly RecordRef[],
  ) => {
    const distinct = distinctRecords(records);
    set((s) => {
      pageDraft(s, tabId).recordEditor =
        distinct.length === 0 ? null : castDraft({ table, records: distinct });
    });
  };

  /** Asks `tabId`'s record editor form to put the focus on its first item,
   * once it's on screen (see `RecordEditorFocus`). */
  const requestRecordEditorFocus = (tabId: string) =>
    set((s) => {
      s.recordEditorFocus = { tabId, seq: ++recordEditorFocusSeq };
    });

  /** Dynamic updates: while a tab's sidebar is open, keep it pointed at the
   * tab's current result-row selection rather than the row(s) it was opened
   * on — selecting a different row re-points it, widening the selection puts
   * the editor on every record it covers, and clearing the selection closes
   * it. A selection emptied by the rows being replaced is not the user
   * clearing it, though, so the editor stays open on what it has. Opening the
   * sidebar from nothing is *not* this action's job (the context menu and the
   * `results.edit_selected` command do that).
   *
   * It must react only to the selection (or lineage), never to its own write to
   * the editor target — otherwise it would loop. That's why it reads `get()`
   * once at the top: this function isn't a subscription input (`createStores()` calls it from a
   * listener, not a selector), so there's nothing for the loop to form
   * through. */
  const resyncRecordEditors = () => {
    const s = get();
    for (const [tabId, page] of Object.entries(s.pages)) {
      const selection = page.selection?.rows ?? EMPTY_SELECTION;
      // Selecting rows again ends the sweep: emptying *this* selection is the
      // user's doing.
      if (selection.size !== 0) sweptSelections.delete(tabId);
      // The selection keeps the editor on the records it was first opened on
      // — beneath any the user has since opened at its top level.
      const current = page.recordEditor?.back?.[0] ?? page.recordEditor;
      if (!current) continue;
      if (selection.size === 0) {
        // A re-run took the rows the editor was opened from, which is no
        // reason to close it: it keeps the record(s) it has, the same as
        // below, until a row is selected again.
        if (sweptSelections.has(tabId)) continue;
        set((draft) => {
          pageDraft(draft, tabId).recordEditor = null;
        });
        continue;
      }
      const records = [...selection]
        .sort((a, b) => a - b)
        .flatMap((index) =>
          selectRowRecords(s, tabId, index).filter(
            (r) => r.table === current.table,
          ),
        );
      // Rows that name no record of this table leave the editor holding the one
      // it has. It stays fully usable — it loaded that record from the database
      // and saves it back there — it simply has no row to write through any
      // more: nothing to patch in place after a save, nowhere to put the ✱.
      // Only the user *emptying the selection* closes the sidebar (above),
      // because that's the user putting the rows down; this is the rows moving
      // out from under a still-open editor, which a refresh can do at any
      // moment.
      if (records.length === 0) continue;
      // The same records it's on already (a re-run, the lineage landing) leave
      // the editor where the user has taken it.
      const distinct = distinctRecords(records);
      if (
        distinct.length === current.records.length &&
        distinct.every((record, i) => sameRecord(record, current.records[i]))
      ) {
        continue;
      }
      setRecordEditorRecords(tabId, current.table, records);
    }
  };

  /** Shows folder `id`'s contents, if they aren't already. */
  const expandFolder = (id: string) => {
    if (!get().expandedFolders.has(id)) actions.toggleFolderExpanded(id);
  };

  /** Moves tree items in the loaded lists ahead of the backend's copy — the
   * optimistic half of `source.arrange`. */
  const applyPlacementsLocally = (placements: readonly Placement[]) => {
    if (placements.length === 0) return;
    set((s) => {
      const next = applyPlacements(s.sources.data, s.folders.data, placements);
      s.sources.data = next.sources;
      s.folders.data = next.folders;
    });
  };

  // ── Creating and deleting playlists ─────────────────────────────────────────
  //
  // A playlist is saved from the moment it exists (its entries are records),
  // so none of these is optimistic about creating one: the tab opens once the
  // backend has it. Each is one `dml` request (see `query/playlistEntries.ts`),
  // and a failure is the error bar's to report, as for every request.

  /** Saves a new playlist — `name`, `definition`, and an entry for each of
   * `entries` (a track and its position) — at the top of `folder`, then lists
   * it in the explorer and, unless `open` is false, opens it in a new, active
   * tab: beside tab `open.beside` when that's open, or at the end of the tab
   * bar. Resolves to its source once that's done, or to `undefined` once the
   * write has failed. */
  const createPlaylist = async (
    playlist: {
      name: string;
      folder: string | null;
      definition: PlaylistDefinition;
    },
    entries: readonly Omit<PlaylistEntry, "id">[],
    open: { beside?: string } | false = {},
  ): Promise<Source | undefined> => {
    const now = nowEpoch();
    const { sources, folders } = get();
    const playlistId = newUuid();
    const source: Source = {
      id: newUuid(),
      kind: "playlist",
      name: playlist.name,
      createdAt: now,
      modifiedAt: now,
      lastPlay: now,
      definition: playlistDefinitionToStored(playlist.definition),
      parent: playlist.folder,
      position: topPosition(sources.data, folders.data, playlist.folder),
      queryId: null,
      playlistId,
    };
    try {
      await sendPlaylistWrites(
        createPlaylistWrites(
          {
            sourceId: source.id,
            playlistId,
            name: source.name,
            createdAt: now,
            folder: source.parent,
            position: source.position,
            definition: source.definition,
          },
          entries,
          newUuid,
        ),
      );
    } catch (err) {
      console.error("playlist create failed", err);
      return undefined;
    }
    set((s) => {
      s.sources.data = [source, ...s.sources.data];
    });
    if (source.parent !== null) expandFolder(source.parent);
    if (!open) return source;
    // Re-read after the await: the tabs may have moved meanwhile.
    const beside =
      open.beside === undefined
        ? -1
        : get().tabs.findIndex((t) => t.id === open.beside);
    openSource(source, beside === -1 ? undefined : beside + 1);
    return source;
  };

  /** The `playlist` record source `id` wraps — read from its open tab, or from
   * the explorer's list — or `undefined` for a source that isn't a
   * playlist. */
  const playlistIdOf = (id: string): string | undefined => {
    const t = selectTab(get(), id);
    if (t?.kind === "playlist") return t.playlistId;
    return get().sources.data.find((x) => x.id === id)?.playlistId ?? undefined;
  };

  // ── Writing to a playlist's entries ─────────────────────────────────────────
  //
  // Every change to a playlist's entries made from its page is one undoable
  // step, sent as one request through the playlist's write queue (see
  // `writeStep`). What the request holds is worked out inside the queue, from a
  // fresh read, so that writes queued before it have landed by then.

  /** See {@link AppActions.writeStep}. */
  const writeStep = (
    tabId: string,
    prepare: () => Promise<PreparedStep | undefined>,
  ): Promise<boolean> =>
    entryWrites.run(tabId, async () => {
      let prepared: PreparedStep | undefined;
      try {
        prepared = await prepare();
        if (!prepared) return false;
        if (prepared.writes.apply.length > 0)
          await sendPlaylistWrites(prepared.writes.apply);
        prepared.landed?.();
      } catch (err) {
        console.error("playlist write failed", err);
        return false;
      }
      // Whether anything was sent. A step can come to no writes at all ("Keep
      // only these tracks" when every entry matches, a commit of an order
      // already stored), and is then its definition edit alone.
      const wrote = prepared.writes.apply.length > 0;
      // Re-read after the awaits: the tab may have closed, or its definition
      // moved on, while the writes were in flight.
      if (!selectPageTab(get(), tabId)) return true;
      // An edit made while the writes were in flight went unrecorded
      // (`checkpoint` waits on them). It came first, so it's a step of its
      // own, before this one.
      recordLive(tabId);
      const before = selectPageTab(get(), tabId)?.live;
      const history = get().pages[tabId]?.undo;
      if (!before || !history) return true;
      const { edit } = prepared;
      const after = edit ? produce(before, (d) => edit(d)) : before;
      const definition = pageDefsEqual(before, after)
        ? undefined
        : { before, after };
      if (!wrote && !definition) return true;
      landHistory(
        tabId,
        pushStep(history, {
          writes: wrote ? prepared.writes : undefined,
          definition,
        }),
        wrote,
      );
      return true;
    });

  /** "Remove these tracks" (`keep` false) or "Keep only these tracks" (`keep`
   * true) on playlist page `tabId`: removes every entry its filtered rows list,
   * or every entry they don't, then clears the filter, as one step. The rows on
   * screen say which entries match, so this stands down while they might not
   * be the filter's ({@link selectCanWriteFromRows}). */
  const pruneByFilter = (tabId: string, keep: boolean) => {
    const s = get();
    const t = selectPageTab(s, tabId);
    const result = s.pages[tabId]?.result;
    if (t?.kind !== "playlist" || !result) return;
    if (!selectCanWriteFromRows(s, tabId) || !selectFilterApplied(s, tabId))
      return;
    const matched = new Set<string>();
    for (let row = 0; row < result.rowCount; row++) {
      const entry = rowEntry(result, row);
      if (entry) matched.add(entry.id);
    }
    if (!keep && matched.size === 0) return;
    const { playlistId } = t;
    void writeStep(tabId, async () => {
      const doomed = (await fetchPlaylistEntries(playlistId)).filter(
        (e) => matched.has(e.id) !== keep,
      );
      return {
        writes: removeEntriesWrites(playlistId, doomed),
        edit: (def) => {
          def.filter = { custom: "", presets: [] };
        },
      };
    });
  };

  /** Every entry of playlist `playlistId` (its id and position), in the order
   * `def`'s sort puts them — with no filter, so the entries it hides are put in
   * order too. What committing a sort renumbers. */
  const sortedEntries = async (
    playlistId: string,
    def: PlaylistDefinition,
  ): Promise<RowEntry[]> => {
    await querydownReady();
    // Re-read after the await: the schema is what the query compiles against.
    const schemaJson = get().schema.json;
    if (schemaJson === undefined) throw new Error("No schema to compile with.");
    const { sql, columnAnnotations } = compilePlaylist(
      playlistId,
      // Only the entry columns are read, so the display is left out.
      { ...def, display: { custom: "" } },
      selectEffectivePresets(get()),
      schemaJson,
      selectPrelude(get()),
      { withFilter: false },
    );
    const result = buildResultFromArrow(await runSql(sql), columnAnnotations);
    const entries: RowEntry[] = [];
    for (let row = 0; row < result.rowCount; row++) {
      const entry = rowEntry(result, row);
      if (!entry) throw new Error(`Playlist row ${row} lists no entry.`);
      entries.push(entry);
    }
    return entries;
  };

  // ── Rearranging a playlist's rows ───────────────────────────────────────────
  //
  // Rows dragged to another place among a playlist page's rows are shown there
  // at once (the result is swapped for a reordered view of itself), and then
  // the new order is written as one step through the playlist's write queue.
  // The rows reload once it lands, or once it has failed, which puts the
  // stored order back on screen.

  /** Selects rows `rows` of `tabId`'s results, as clicking the first and
   * shift-clicking the last would (they needn't be contiguous). With none,
   * nothing is selected, and multi-select mode ends with the selection. */
  const selectRows = (tabId: string, rows: readonly number[]) => {
    const next = someRows(rows);
    set((s) => {
      const page = pageDraft(s, tabId);
      if (next) page.selection = castDraft(next);
      else {
        delete page.selection;
        page.multiSelect = false;
        page.rangeSelect = false;
      }
    });
  };

  /** Selects the rows of `result` (`tabId`'s) that list entries `ids`. */
  const selectEntryRows = (
    tabId: string,
    result: QueryResult,
    ids: ReadonlySet<string>,
  ) => {
    const rows: number[] = [];
    for (let row = 0; row < result.rowCount; row++) {
      const entry = rowEntry(result, row);
      if (entry && ids.has(entry.id)) rows.push(row);
    }
    selectRows(tabId, rows);
  };

  /** What dropping the rows in hand at `gap` among playlist page `tabId`'s
   * rows would do, or `undefined` when it would rearrange nothing: the page
   * can't be written from its rows now (`selectCanWriteFromRows`, which also
   * blocks a rearrangement while any write to the playlist is in flight), or
   * the rows would stay where they are. The rows in hand are the selection,
   * which nothing changes during a drag. */
  const rearrangementAt = (
    tabId: string,
    gap: number,
  ): RowRearrangement | undefined => {
    const s = get();
    const result = s.pages[tabId]?.result;
    if (!result || !selectCanWriteFromRows(s, tabId)) return undefined;
    const rows = [...selectRowSelection(s, tabId)].sort((a, b) => a - b);
    return rowRearrangement(result.rowCount, rows, gap);
  };

  /** Drops the rows in hand, which list entries `entryIds` (in the order
   * shown), at `gap` among playlist page `tabId`'s rows. Returns whether it
   * did.
   *
   * The moved entries get positions between those of the visible rows they
   * now sit between, or the whole playlist is renumbered when they don't fit
   * (`rearrangeMoves`). When a sort applies, the order on screen isn't the
   * stored one, so the whole playlist is renumbered in that order with the
   * move made in it, and the sort is reset to "Playlist order": committing the
   * sort and the move together, as one step. */
  const rearrangeRows = (
    tabId: string,
    entryIds: readonly string[],
    gap: number,
  ): boolean => {
    const s = get();
    const t = selectPageTab(s, tabId);
    const result = s.pages[tabId]?.result;
    const move = rearrangementAt(tabId, gap);
    if (t?.kind !== "playlist" || !result || !move) return false;
    const rows = [...selectRowSelection(s, tabId)].sort((a, b) => a - b);
    const ids = rows.map((row) => rowEntry(result, row)?.id);
    // The rows in hand are still the ones picked up.
    if (ids.join("\n") !== entryIds.join("\n")) return false;
    const neighbor = (row: number | undefined) =>
      row === undefined ? undefined : rowEntry(result, row)?.id;
    const above = neighbor(move.above);
    const below = neighbor(move.below);
    const sorted = selectSortApplied(s, tabId);
    // The sort the user is looking at, which the move is made in.
    const { playlistId, live } = t;

    // Shown at once: the same rows, in the new order, the moved ones still
    // selected. The grid keeps its place, as it does for a refresh.
    const reordered = result.reordered(move.order);
    set((d) => {
      const page = pageDraft(d, tabId);
      page.result = castDraft(reordered);
      page.resultIsRefresh = true;
      for (const track of tracksFrom(d, tabId)) {
        if (track.rowIndex !== null) {
          track.rowIndex = move.order.indexOf(track.rowIndex);
        }
      }
    });
    selectRows(
      tabId,
      rows.map((_, i) => move.at + i),
    );
    rearranged.set(tabId, new Set(entryIds));

    void writeStep(tabId, async () => {
      if (sorted) {
        const order = await sortedEntries(playlistId, live);
        const byId = new Map(order.map((e) => [e.id, e]));
        const moved = entryIds.map((id) => byId.get(id));
        if (!allDefined(moved) || (above !== undefined && !byId.has(above)))
          return undefined;
        return {
          writes: setPositionsWrites(
            renumberMoves(moveAfter(order, moved, above)),
          ),
          edit: (def) => {
            def.sort = playlistOrderContent();
          },
        };
      }
      // Read inside the queue, so the positions are the stored ones.
      const all = await fetchPlaylistEntries(playlistId);
      const byId = new Map(all.map((e) => [e.id, e]));
      const moved = entryIds.map((id) => byId.get(id));
      const find = (id: string | undefined) =>
        id === undefined ? undefined : byId.get(id);
      // An entry gone from under the drop (written elsewhere) leaves the drop
      // nothing to go by, and the reload shows what's stored.
      if (
        !allDefined(moved) ||
        (above !== undefined && !byId.has(above)) ||
        (below !== undefined && !byId.has(below))
      )
        return undefined;
      return {
        writes: setPositionsWrites(
          rearrangeMoves(all, moved, find(above), find(below)),
        ),
      };
    }).then((landed) => {
      if (landed) return;
      // The stored order, back on screen. The error bar has already reported
      // a refused write.
      lastRunSql.delete(tabId);
      runQuery(tabId);
    });
    return true;
  };

  // Field metadata writes go out one at a time, so a quick second change can't
  // overtake the first on its way to the database.
  let fieldMetadataWrites: Promise<unknown> = Promise.resolve();
  const writeFieldMetadata = (write: () => Promise<unknown>) => {
    fieldMetadataWrites = fieldMetadataWrites.then(write).catch((err) => {
      // The error bar has already reported it. What's on screen shows a change
      // that didn't land, so what's stored goes back on screen.
      console.error("field metadata write failed", err);
      return actions.loadFieldMetadata();
    });
    return fieldMetadataWrites;
  };
  /** Sets columns of the user's row for `field` of `table`, in `s`: making the
   * row if it has none, and deleting it once it overrides nothing, as the
   * server does. */
  const overrideField = (
    s: Draft<AppState>,
    table: string,
    field: FieldRef,
    patch: Partial<FieldOverride>,
  ) => {
    const fields = (s.fieldMetadata.data[table] ??= {});
    const key = fieldRefKey(field);
    const row = Object.assign(fields[key] ?? emptyFieldOverride(), patch);
    if (overridesNothing(row)) delete fields[key];
    else fields[key] = row;
  };
  /** Gives `orders`' fields of `table` their sort keys, in state. */
  const placeFields = (table: string, orders: readonly FieldOrder[]) =>
    set((s) => {
      for (const { field, order } of orders) {
        overrideField(s, table, field, { order });
      }
    });
  /** Every field of `table`'s form, by what metadata keys it on, in their
   * default order (`defaultFields`). */
  const tableFieldRefs = (s: AppState, table: string): FieldRef[] =>
    defaultFields(
      s.schema.allTables,
      table,
      s.computedColumns.data,
      selectEffectiveContextualQueries(s),
    ).map(fieldRef);

  /** Puts `field`, just added to `table`, at the end of its fields — in state
   * now, and in the database once `after`, the write that makes the field,
   * has landed: its order refers to it. */
  const appendField = (
    table: string,
    field: FieldRef,
    after: Promise<unknown>,
  ) => {
    const s0 = get();
    const refs = tableFieldRefs(s0, table);
    const metadata = selectTableMetadata(s0, table);
    let orders = appendFieldOrders(refs, metadata, field);
    if (!isArranged(s0.fieldMetadata.data[table])) {
      orders = materializeFieldOrders(refs, metadata, orders);
    }
    if (orders.length === 0) return;
    placeFields(table, orders);
    void after.then(() =>
      writeFieldMetadata(() =>
        metadataFieldSetOrder({ ...tableRef(table), orders }),
      ),
    );
  };

  // A computed column's writes go out in the field metadata's queue: renaming
  // or deleting one rewrites the metadata of its field, which a change to that
  // metadata made just before must already have reached.
  const writeComputedColumn = (write: () => Promise<unknown>) =>
    writeFieldMetadata(() =>
      write().catch((err: unknown) => {
        // As a field metadata write's failure: what's stored goes back on
        // screen, the columns as well as their fields' metadata.
        void actions.loadComputedColumns();
        throw err;
      }),
    );
  const computedColumnSaveKey = (table: string, name: string) =>
    `computed-column\n${table}\n${name}`;

  // Custom comparison writes go out one at a time, so a rename reaches the
  // database after the condition typed just before it.
  let comparisonWrites: Promise<unknown> = Promise.resolve();
  const writeComparison = (write: () => Promise<unknown>) => {
    comparisonWrites = comparisonWrites.then(write).catch((err) => {
      // What's stored goes back on screen.
      console.error("custom comparison write failed", err);
      return actions.loadCustomComparisons();
    });
    return comparisonWrites;
  };
  const comparisonSaveKey = (table: string, name: string) =>
    `custom-comparison\n${table}\n${name}`;

  // Contextual query writes go out one at a time too, for the same reason.
  let contextualQueryWrites: Promise<unknown> = Promise.resolve();
  const writeContextualQuery = (write: () => Promise<unknown>) => {
    contextualQueryWrites = contextualQueryWrites.then(write).catch((err) => {
      // As a field metadata write's failure: what's stored goes back on
      // screen.
      console.error("contextual query write failed", err);
      return actions.loadContextualQueries();
    });
    return contextualQueryWrites;
  };
  const contextualQuerySaveKey = (id: string) => `contextual-query\n${id}`;
  /** Changes contextual query `id` as it's in force, in state: one of the
   * user's own in its row, and one of the app's in the user's override of
   * it, which is made if there's none, and goes once it overrides nothing
   * (`normalizedOverride`). */
  const patchContextualQuery = (
    id: string,
    patch: (
      query: ContextualQuery,
    ) => Partial<Pick<ContextualQueryRow, "name" | "definition">>,
  ) => {
    const query = selectContextualQuery(get(), id);
    if (!query) return;
    const changes = patch(query);
    const app = builtInContextualQuery(id);
    set((s) => {
      const rows = s.contextualQueries.data;
      const at = rows.findIndex((q) => q.id === id);
      const old: ContextualQueryRow | undefined = rows[at];
      if (!app && !old) return;
      const changed: ContextualQueryRow = {
        ...(old ?? { id, tableName: query.tableName, name: null }),
        definition: old?.definition ?? null,
        ...changes,
      };
      const row = app ? normalizedOverride(app, changed) : changed;
      const next = [...rows];
      if (row === null) {
        if (at !== -1) next.splice(at, 1);
      } else if (at === -1) next.push(row);
      else next[at] = row;
      s.contextualQueries.data = castDraft(next);
    });
  };
  /** Writes what's in state for contextual query `id`: for one of the user's
   * own, `write`; for one of the app's, the user's override as it's in state
   * as the write goes out, made, updated or deleted. */
  const writeQueryOrOverride = (
    id: string,
    write: (row: ContextualQueryRow) => Promise<unknown>,
  ) =>
    writeContextualQuery(() => {
      const row = selectContextualQueryRow(get(), id);
      if (builtInContextualQuery(id)) {
        return putContextualQueryOverride(id, row ?? null);
      }
      return row ? write(row) : Promise.resolve();
    });

  // Table settings writes go out one at a time too.
  let tableSettingsWrites: Promise<unknown> = Promise.resolve();
  const writeTableSettings = (write: () => Promise<unknown>) => {
    tableSettingsWrites = tableSettingsWrites.then(write).catch((err) => {
      // As a field metadata write's failure: what's stored goes back on
      // screen.
      console.error("table settings write failed", err);
      return actions.loadTableSettings();
    });
    return tableSettingsWrites;
  };
  /** Sets columns of the user's row for `table`, in `s`: making the row if it
   * has none, and deleting it once it overrides nothing, as the server does. */
  const overrideTable = (
    s: Draft<AppState>,
    table: string,
    patch: Partial<TableSettings>,
  ) => {
    const rows = s.tableSettings.data;
    const row = Object.assign(rows[table] ?? defaultTableSettings(), patch);
    if (tableOverridesNothing(row)) delete rows[table];
    else rows[table] = row;
  };
  const tableQuerydownSaveKey = (table: string, setting: QuerydownSetting) =>
    `table-querydown\n${table}\n${setting}`;

  /** Runs every open page again whose rows were compiled under what's just
   * changed — a setting the compiler is handed. A pristine query has no rows
   * to be stale. */
  const rerunOpenPages = () => {
    for (const t of get().tabs) {
      if (
        (t.kind === "query" || t.kind === "playlist") &&
        !selectIsPristine(get(), t.id)
      ) {
        runEdited(t.id);
      }
    }
  };

  const fieldQuerydownSaveKey = (
    table: string,
    field: FieldRef,
    section: EmbedSection,
  ) => fieldQuerydownKey(table, fieldRefKey(field), section);
  /** {@link fieldQuerydownSaveKey}, by the field's {@link fieldRefKey}. */
  const fieldQuerydownKey = (
    table: string,
    fieldKey: string,
    section: EmbedSection,
  ) => `field-querydown\n${table}\n${fieldKey}\n${section}`;

  // ── Live updates ──────────────────────────────────────────────────────
  //
  // Each live list is refetched when another device changes it (see
  // `stores/liveUpdates.ts` and `specs/2026-11-live-updates/spec.md`), and
  // merged in by the rules below, which the boot loads follow too:
  //
  // 1. An edit of this device's the backend hasn't acknowledged keeps its local
  //    version. One in flight is the live-update tracker's to wait out; one
  //    still waiting in the idle queue is kept here, item by item.
  // 2. A list that came back the same keeps its old reference, so nothing that
  //    watches it by reference hears of it.

  /** Set while another device's change is being applied, so what follows from
   * it (the cross-store rules in `createStores()`) can tell it from this
   * device's own edit: a change from elsewhere updates definitions, and never
   * re-runs the data shown under them. */
  let remoteDepth = 0;
  const asRemote = (apply: () => void) => {
    remoteDepth++;
    try {
      apply();
    } finally {
      remoteDepth--;
    }
  };

  /** `preset.list` merged into the presets as this device has them: a preset
   * with changes the backend hasn't acknowledged keeps them, and the
   * backend's copy becomes what a revert goes back to. */
  const mergePresets = (
    s: Draft<AppState>,
    data: readonly Preset[],
    choices: readonly BuiltInPresetDefault[] | null,
  ) => {
    // A stand-in backend may answer a list it doesn't know with nothing.
    const chosen = Object.fromEntries(
      (choices ?? []).map((c) => [c.id, c.isDefault]),
    );
    if (!deepEqual(get().builtInPresetDefaults, chosen)) {
      s.builtInPresetDefaults = chosen;
    }
    const local = new Map(get().presets.map((p) => [p.id, p]));
    const merged = withBuiltInPresets(
      data.map((p) => {
        const save = s.presetSaves[p.id];
        if (!save) return p;
        if (!deepEqual(save.saved, p)) save.saved = p;
        return local.get(p.id) ?? p;
      }),
      chosen,
    );
    if (!deepEqual(get().presets, merged)) s.presets = merged;
    noteListedNames(s);
  };

  /** `metadata.field.list`, with each field's Querydown still waiting to be
   * written kept as it's on screen. */
  const mergedFieldMetadata = (
    rows: readonly FieldMetadataRow[],
  ): OverridesByTable => {
    const local = get().fieldMetadata.data;
    const data: Record<string, Record<string, FieldOverride>> = {
      ...groupFieldMetadata(rows),
    };
    for (const [table, fields] of Object.entries(local)) {
      for (const [key, entry] of Object.entries(fields)) {
        for (const section of ["display", "sorting"] as const) {
          if (!saves.has(fieldQuerydownKey(table, key, section))) continue;
          const tableFields = (data[table] = { ...data[table] });
          tableFields[key] = {
            ...(tableFields[key] ?? emptyFieldOverride()),
            [section]: entry[section],
          };
        }
      }
    }
    return keepIfEqual(local, data);
  };

  /** `metadata.table.list`, with each setting still waiting to be written
   * kept as it's on screen. */
  const mergedTableSettings = (
    rows: readonly TableMetadataRow[],
  ): TableSettingsByTable => {
    const local = get().tableSettings.data;
    const data = { ...groupTableSettings(rows) };
    for (const [table, settings] of Object.entries(local)) {
      for (const setting of QUERYDOWN_SETTINGS) {
        if (!saves.has(tableQuerydownSaveKey(table, setting))) continue;
        data[table] = {
          ...(data[table] ?? defaultTableSettings()),
          [setting]: settings[setting],
        };
      }
    }
    return keepIfEqual(local, data);
  };

  /** `metadata.computed_column.list`, with each expression still waiting to
   * be written kept as it's on screen. */
  const mergedComputedColumns = (
    rows: readonly ComputedColumnRow[],
  ): readonly ComputedColumnRow[] => {
    const local = get().computedColumns.data;
    let data: readonly ComputedColumnRow[] = rows;
    for (const row of local) {
      if (saves.has(computedColumnSaveKey(rowTable(row), row.name))) {
        data = withComputedExpression(
          data,
          rowTable(row),
          row.name,
          row.expression,
        );
      }
    }
    return keepIfEqual(local, data);
  };

  /** `metadata.custom_comparison.list`, with each condition still waiting to
   * be written kept as it's on screen. */
  const mergedCustomComparisons = (
    rows: readonly CustomComparisonRow[],
  ): readonly CustomComparisonRow[] => {
    const local = get().customComparisons.data;
    let data: readonly CustomComparisonRow[] = rows;
    for (const row of local) {
      if (saves.has(comparisonSaveKey(rowTable(row), row.name))) {
        data = withComparisonExpression(
          data,
          rowTable(row),
          row.name,
          row.expression,
        );
      }
    }
    return keepIfEqual(local, data);
  };

  /** The contextual queries, with each edit still waiting to be written kept
   * as it's on screen. */
  const mergedContextualQueries = (
    data: readonly ContextualQueryRow[],
  ): readonly ContextualQueryRow[] => {
    const local = get().contextualQueries.data;
    const byId = new Map(local.map((query) => [query.id, query]));
    const waiting = (id: string) => saves.has(contextualQuerySaveKey(id));
    const merged = data.flatMap((query) => {
      if (!waiting(query.id)) return [query];
      // An override of one of the app's queries that's to go when the write
      // waiting goes out is gone already.
      const kept = byId.get(query.id);
      return kept ? [kept] : [];
    });
    // And one that the write waiting will make is there already.
    const fetched = new Set(data.map((query) => query.id));
    for (const query of local) {
      if (waiting(query.id) && !fetched.has(query.id)) merged.push(query);
    }
    return keepIfEqual(local, merged);
  };

  /** Whether page tab `t` holds an edit the backend hasn't acknowledged:
   * waiting to be written, or written and refused. Its definition is then
   * this device's, whatever another device does with it. */
  const pageHasUnsavedEdit = (t: PageTab) =>
    saves.has(t.id) || t.saveFailed || !pageDefsEqual(t.live, t.saved);

  /** Applies another device's version of the saved sources and folders: the
   * explorer takes it whole, and each open page follows its source (the
   * spec's "Open query and playlist tabs" table). */
  const applyRemoteSources = (
    data: readonly Source[],
    folders: readonly SourceFolder[],
  ) => {
    const s0 = get();
    const remote = new Map(data.map((x) => [x.id, x]));
    // A query saved here whose add hasn't gone out yet is still this
    // device's to show.
    const adding = s0.sources.data.filter(
      (x) => !remote.has(x.id) && saves.has(x.id),
    );
    const sources = keepIfEqual(s0.sources.data, [...adding, ...data]);
    const nextFolders = keepIfEqual(s0.folders.data, folders);
    const deleted: PageTab[] = [];
    set((s) => {
      if (sources !== s0.sources.data) s.sources.data = castDraft(sources);
      if (nextFolders !== s0.folders.data) {
        s.folders.data = castDraft(nextFolders);
      }
      for (const t of s.tabs) {
        if (t.kind !== "query" && t.kind !== "playlist") continue;
        if (t.kind === "query" && !t.persisted) continue;
        const source = remote.get(t.id);
        if (!source) {
          if (!saves.has(t.id)) deleted.push(snapshot(t));
          continue;
        }
        // Renamed: the tab follows, unless it's being renamed here.
        if (source.name !== t.name && s.renaming?.id !== t.id) {
          t.name = source.name;
        }
      }
    });
    // Definitions edited elsewhere: a page with nothing unsaved takes the
    // new one, as one undoable step, so Undo gets back what this device had.
    // Its rows aren't re-run (see `checkChangedElsewhere`).
    for (const source of data) {
      const t = selectPageTab(get(), source.id);
      if (!t || !selectIsPersisted(get(), t.id)) continue;
      const parse = () =>
        t.kind === "playlist"
          ? playlistDefinitionFromStored(source.definition)
          : definitionFromStored(source.definition);
      const def = parse();
      if (pageDefsEqual(def, t.saved) || pageHasUnsavedEdit(t)) continue;
      recordLive(t.id);
      editPageTab(t.id, (x) => {
        assignDefinition(x, "saved", def);
        assignDefinition(x, "live", parse());
      });
      recordLive(t.id);
    }
    // Deleted elsewhere. A query's page stays open as an unsaved query, with
    // what it had: nothing the user was looking at disappears. A playlist
    // exists only as its records, so there's nothing to keep its page open on.
    for (const t of deleted) {
      if (t.kind === "query") {
        saves.cancel(t.id);
        const parent = s0.sources.data.find((x) => x.id === t.id)?.parent;
        editQueryTab(t.id, (x) => {
          x.persisted = false;
          x.saveFailed = false;
          x.folder = parent ?? null;
        });
      } else {
        closeTab(t.id);
      }
    }
    if (deleted.length === 1) {
      const t = deleted[0];
      const name = t.name ? `“${t.name}”` : "A query";
      showToast(`${name} was deleted on another device`);
    } else if (deleted.length > 1) {
      showToast(`${deleted.length} open pages were deleted on another device`);
    }
  };

  /** Marks each page whose rows no longer answer its query as it now
   * compiles: the SQL it would run differs from the SQL its rows came from.
   * Called after another device's change to anything a page compiles from (a
   * definition, a preset, the prelude, a computed column, a comparison, the
   * schema), which updates the definitions but leaves the rows to the user's
   * next Refresh. Needs no record of what changed: it asks the compiler. */
  const checkChangedElsewhere = async () => {
    await querydownReady();
    const s = get();
    const schemaJson = s.schema.json;
    if (schemaJson === undefined) return;
    const flags = new Map<string, boolean>();
    for (const t of s.tabs) {
      if (t.kind !== "query" && t.kind !== "playlist") continue;
      const ran = lastRunSql.get(t.id);
      if (ran === undefined || !s.pages[t.id]?.result) continue;
      let sql: string | undefined;
      try {
        sql = compilePage(t, schemaJson).sql;
      } catch {
        // It doesn't compile any more, which is a change too.
      }
      flags.set(t.id, sql !== ran);
    }
    set((draft) => {
      for (const [id, changed] of flags) {
        const page = draft.pages[id];
        if (page && (page.changedElsewhere ?? false) !== changed) {
          page.changedElsewhere = changed;
        }
      }
    });
  };

  /** What `refreshLive` does for each topic the app store holds: refetch
   * the list, then (unless a write of this device's overtook the fetch)
   * merge it in as another device's change. */
  const refreshTopic = async (
    topic: Topic,
    superseded: () => boolean,
  ): Promise<boolean> => {
    switch (topic) {
      case "sources": {
        const [data, folders] = await Promise.all([sourceList(), folderList()]);
        if (superseded()) return false;
        asRemote(() => applyRemoteSources(data, folders ?? []));
        break;
      }
      case "presets": {
        const [data, choices] = await Promise.all([
          presetList(),
          presetBuiltInDefaultList(),
        ]);
        if (superseded()) return false;
        asRemote(() => set((s) => mergePresets(s, data, choices)));
        break;
      }
      case "settings": {
        const list = await settingList();
        if (superseded()) return false;
        asRemote(() =>
          set((s) => {
            const next = keepIfEqual(
              get().settingOverrides,
              overridesFromEntries(list ?? []),
            );
            if (next !== get().settingOverrides) {
              s.settingOverrides = castDraft(next);
            }
            // The prelude being edited here stays, unless it's now what's in
            // force, when there's nothing left unsaved.
            if (s.preludeDraft !== null) {
              const prelude = settingValue(next, "querydown_prelude");
              if (s.preludeDraft === prelude) s.preludeDraft = null;
            }
          }),
        );
        break;
      }
      case "field-metadata": {
        const rows = (await metadataFieldList()) ?? [];
        if (superseded()) return false;
        const data = mergedFieldMetadata(rows);
        if (data === get().fieldMetadata.data) return true;
        asRemote(() =>
          set((s) => {
            s.fieldMetadata.data = castDraft(data);
          }),
        );
        return true;
      }
      case "table-settings": {
        const rows = (await metadataTableList()) ?? [];
        if (superseded()) return false;
        const data = mergedTableSettings(rows);
        if (data === get().tableSettings.data) return true;
        asRemote(() =>
          set((s) => {
            s.tableSettings.data = castDraft(data);
          }),
        );
        break;
      }
      case "computed-columns": {
        const rows = (await metadataComputedColumnList()) ?? [];
        if (superseded()) return false;
        const data = mergedComputedColumns(rows);
        if (data === get().computedColumns.data) return true;
        asRemote(() =>
          set((s) => {
            s.computedColumns.data = castDraft(data);
          }),
        );
        break;
      }
      case "custom-comparisons": {
        const rows = (await metadataCustomComparisonList()) ?? [];
        if (superseded()) return false;
        const data = mergedCustomComparisons(rows);
        if (data === get().customComparisons.data) return true;
        asRemote(() =>
          set((s) => {
            s.customComparisons.data = castDraft(data);
          }),
        );
        break;
      }
      case "contextual-queries": {
        const fetched = await fetchContextualQueries();
        if (superseded()) return false;
        const data = mergedContextualQueries(fetched);
        if (data === get().contextualQueries.data) return true;
        asRemote(() =>
          set((s) => {
            s.contextualQueries.data = castDraft(data);
          }),
        );
        return true;
      }
      case "schema": {
        const json = await runSqlScalar(INTROSPECTION_SQL);
        if (superseded()) return false;
        if (json === get().schema.json) return true;
        asRemote(() =>
          set((s) => {
            s.schema = castDraft({
              status: "ready",
              json,
              ...readSchemaTables(json),
            });
          }),
        );
        break;
      }
      case "ratings": {
        // Only a vocabulary already loaded follows: otherwise the next menu
        // offering ratings loads it fresh anyway.
        const s = get();
        if (s.ratings.status !== "ready" || s.schema.json === undefined) {
          return true;
        }
        const data = await fetchRatings(s.schema.json);
        if (superseded()) return false;
        const next = keepIfEqual(get().ratings.data, data);
        if (next === get().ratings.data) return true;
        asRemote(() =>
          set((draft) => {
            draft.ratings.data = castDraft(next);
          }),
        );
        return true;
      }
      case "keybindings":
        // The commands store's (see `createStores()`).
        return true;
    }
    await checkChangedElsewhere();
    return true;
  };

  // ── Structure changes ───────────────────────────────────────────────────
  //
  // A rename or a removal of a table, a column, a computed column or a custom
  // comparison is checked against every piece of stored Querydown first
  // (`query/structureChange/`, and
  // `specs/2026-12-structure-change-codemods/spec.md`). The review is
  // `s.structureChange`; what it checks with stays here.

  /** What the review under way checks with: the analyzer (made once the
   * Querydown module has loaded), the snapshot of what's stored that every
   * plan of it is worked out in, the modifications already made, and how to
   * tell the caller the change was made, or not. */
  type StructureSession = {
    analyzer: Codemodder | null;
    world: StructureWorld;
    cache: PlanCache;
    /** Stops the check's warm-up, when the review is cancelled. */
    warmUp: AbortController;
    settle: (applied: boolean) => void;
  };
  let structureSession: StructureSession | undefined;

  /** Resolves once the browser has painted what's been rendered so far. */
  const nextFrame = () =>
    new Promise<void>((resolve) => {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => setTimeout(resolve, 0));
      } else {
        setTimeout(resolve, 0);
      }
    });

  /** Everything the store holds of stored Querydown, as a plan reads it, and
   * the open pages whose working definitions aren't stored. */
  const structureWorld = (): StructureWorld => {
    const s = get();
    return {
      schemaJson: s.schema.json ?? "",
      tables: s.schema.allTables,
      tableSettings: s.tableSettings.data,
      computedColumns: s.computedColumns.data,
      customComparisons: s.customComparisons.data,
      userPrelude: selectUserPrelude(s),
      presets: s.presets,
      sources: s.sources.data,
      pages: pagesToCheck(
        s.tabs.filter(
          (t): t is PageTab => t.kind === "query" || t.kind === "playlist",
        ),
      ),
      fieldMetadata: s.fieldMetadata.data,
      contextualQueries: s.contextualQueries.data,
    };
  };

  /** Leaves the review up with no plan, saying why. The change can still be
   * made, with nothing rewritten. */
  const failStructureCheck = (err: unknown) => {
    console.error("structure change check failed", err);
    set((s) => {
      if (!s.structureChange) return;
      s.structureChange.plan = null;
      s.structureChange.status = "ready";
      s.structureChange.error = `Saved Querydown couldn’t be checked: ${describeError(err)}`;
    });
  };

  /** Works out the review's plan under its choices as they stand. */
  const planStructure = (): StructurePlan | undefined => {
    const session = structureSession;
    const pending = get().structureChange;
    if (!session || !pending) return undefined;
    if (!session.analyzer) {
      failStructureCheck(new Error("Querydown won’t take the schema."));
      return undefined;
    }
    let plan: StructurePlan;
    try {
      plan = planStructureChange(
        session.analyzer,
        session.world,
        pending.change,
        new Set(pending.chosen),
        session.cache,
      );
    } catch (err) {
      failStructureCheck(err);
      return undefined;
    }
    set((s) => {
      if (!s.structureChange) return;
      s.structureChange.plan = castDraft(plan);
      s.structureChange.status = "ready";
    });
    return plan;
  };

  /** What the store holds of what `operation` has just changed on the
   * server, where that's the store's to say rather than a list's to read
   * again: what's open on the Data structure page under a renamed table,
   * computed column or comparison stays open under its new name, and a
   * computed column or comparison renamed or removed is renamed or removed
   * here, what's customized about its field with it. */
  const applyStructureOperation = (
    s: Draft<AppState>,
    operation: DdlOperation,
  ) => {
    const m = s.structure;
    const carry = (before: string, after: string) => {
      if (m.expanded[before]) m.expanded[after] = true;
      delete m.expanded[before];
      if (m.reveal === before) m.reveal = after;
    };
    switch (operation.op) {
      case "renameTable":
        m.expanded = renameExpandedTable(
          m.expanded,
          qualifiedTableName(operation.schemaName, operation.tableName),
          qualifiedTableName(operation.schemaName, operation.newName),
        );
        break;
      case "renameComputedColumn": {
        const table = qualifiedTableName(
          operation.schemaName,
          operation.tableName,
        );
        const { name, newName } = operation;
        s.computedColumns.data = s.computedColumns.data.map((row) =>
          rowTable(row) === table && row.name === name
            ? { ...row, name: newName }
            : row,
        );
        const metadata = s.fieldMetadata.data[table];
        if (metadata) {
          s.fieldMetadata.data[table] = castDraft(
            renameComputedField(metadata, name, newName),
          );
        }
        carry(
          structureFieldId(table, { computedColumn: name }),
          structureFieldId(table, { computedColumn: newName }),
        );
        break;
      }
      case "dropComputedColumn": {
        const table = qualifiedTableName(
          operation.schemaName,
          operation.tableName,
        );
        const field: FieldRef = { computedColumn: operation.name };
        s.computedColumns.data = s.computedColumns.data.filter(
          (row) => !(rowTable(row) === table && row.name === operation.name),
        );
        const metadata = s.fieldMetadata.data[table];
        if (metadata) {
          s.fieldMetadata.data[table] = castDraft(
            withoutField(metadata, field),
          );
        }
        delete m.expanded[structureFieldId(table, field)];
        break;
      }
      case "renameCustomComparison": {
        const table = qualifiedTableName(
          operation.schemaName,
          operation.tableName,
        );
        const { name, newName } = operation;
        s.customComparisons.data = s.customComparisons.data.map((row) =>
          rowTable(row) === table && row.name === name
            ? { ...row, name: newName }
            : row,
        );
        carry(comparisonItemId(table, name), comparisonItemId(table, newName));
        break;
      }
      case "dropCustomComparison": {
        const table = qualifiedTableName(
          operation.schemaName,
          operation.tableName,
        );
        s.customComparisons.data = s.customComparisons.data.filter(
          (row) => !(rowTable(row) === table && row.name === operation.name),
        );
        delete m.expanded[comparisonItemId(table, operation.name)];
        break;
      }
      default:
        break;
    }
  };

  /** Drops a write waiting for what `operation` has just removed. */
  const cancelSavesOf = (operation: DdlOperation) => {
    if (operation.op === "dropComputedColumn") {
      saves.cancel(
        computedColumnSaveKey(
          qualifiedTableName(operation.schemaName, operation.tableName),
          operation.name,
        ),
      );
    } else if (operation.op === "dropCustomComparison") {
      saves.cancel(
        comparisonSaveKey(
          qualifiedTableName(operation.schemaName, operation.tableName),
          operation.name,
        ),
      );
    }
  };

  /** Puts what `plan` has just written into the saved queries and playlists
   * and the open pages, without running any: a page with nothing unsaved
   * takes its source's new definition, as one undoable step (as from another
   * device, `applyRemoteSources`); one with unsaved edits takes the plan's
   * rewrite of them, and writes it as an edit of its own would be. A query
   * the plan deleted goes, its page with it, as a deletion does. */
  const applyPlanToPages = (plan: StructurePlan) => {
    for (const effect of plan.effects.sources) {
      if ("deleted" in effect) {
        set((s) => {
          s.sources.data = s.sources.data.filter((q) => q.id !== effect.id);
        });
        saves.cancel(effect.id);
        if (selectPageTab(get(), effect.id)) closeTab(effect.id);
        continue;
      }
      const stored =
        effect.kind === "query"
          ? definitionToStored(effect.definition)
          : playlistDefinitionToStored(effect.definition);
      set((s) => {
        const source = s.sources.data.find((q) => q.id === effect.id);
        if (source) source.definition = stored;
      });
      const t = selectPageTab(get(), effect.id);
      if (!t) continue;
      const parse = () =>
        effect.kind === "query"
          ? definitionFromStored(stored)
          : playlistDefinitionFromStored(stored);
      const unsaved = pageHasUnsavedEdit(t);
      if (!unsaved) recordLive(t.id);
      editPageTab(t.id, (x) => {
        assignDefinition(x, "saved", parse());
        if (!unsaved) assignDefinition(x, "live", parse());
      });
      if (!unsaved) recordLive(t.id);
    }
    for (const { tabId, live } of plan.effects.pages) {
      if (!selectPageTab(get(), tabId)) continue;
      recordLive(tabId);
      editPageTab(tabId, (x) => {
        assignDefinition(x, "live", live);
      });
      recordLive(tabId);
      deferSave(tabId);
    }
  };

  /** The operations that change no table, only the app's definitions,
   * which {@link applyStructureOperation} has already put in the store. */
  const DEFINITION_OPERATIONS: ReadonlySet<DdlOperation["op"]> = new Set([
    "renameComputedColumn",
    "dropComputedColumn",
    "renameCustomComparison",
    "dropCustomComparison",
  ]);

  /** Reads again what a `ddl` request has just changed on the server: this
   * device's own change isn't echoed back to it by the change stream. The
   * schema, and every list that names a table or a column the operations
   * renamed or dropped, or that `rewrites` wrote to. */
  const reloadAfterDdl = async (
    operations: readonly DdlOperation[],
    rewrites: readonly DdlRewrite[],
  ) => {
    const touches = (...ops: DdlOperation["op"][]) =>
      operations.some((operation) => ops.includes(operation.op));
    const writes = (...kinds: DdlRewrite["kind"][]) =>
      rewrites.some((rewrite) => kinds.includes(rewrite.kind));
    const structural = operations.some(
      (operation) => !DEFINITION_OPERATIONS.has(operation.op),
    );
    const tables = touches("renameTable", "dropTable");
    const reads: Promise<void>[] = [];
    if (structural) reads.push(actions.loadSchema());
    if (
      touches(
        "renameTable",
        "dropTable",
        "renameColumn",
        "dropColumn",
        "setColumnLink",
      ) ||
      writes("fieldQuerydown")
    ) {
      reads.push(actions.loadFieldMetadata());
    }
    if (tables || writes("tableQuerydown")) {
      reads.push(actions.loadTableSettings());
    }
    if (tables || writes("computedColumnExpression")) {
      reads.push(actions.loadComputedColumns());
    }
    if (tables || writes("customComparisonExpression")) {
      reads.push(actions.loadCustomComparisons());
    }
    if (tables || writes("contextualQuery", "deleteContextualQuery")) {
      reads.push(actions.loadContextualQueries());
    }
    if (touches("renameTable") || writes("presetDefinition", "deletePreset")) {
      reads.push(actions.loadPresets());
    }
    if (writes("prelude")) reads.push(actions.loadSettings());
    await Promise.all(reads);
    // The page's statistics are of the tables as they were.
    if (structural && get().tableSummaries.status !== "idle") {
      void actions.loadTableSummaries();
    }
  };

  const actions: AppActions = {
    ...timeline.actions,
    ...onboarding.actions,
    loadSources: async () => {
      // Sources and folders load together: the explorer builds one tree of
      // both, which one list without the other would scramble.
      set((s) => {
        s.sources.status = "loading";
        s.folders.status = "loading";
      });
      try {
        const [data, folders] = await Promise.all([sourceList(), folderList()]);
        set((s) => {
          s.sources = { status: "ready", data };
          s.folders = { status: "ready", data: folders ?? [] };
        });
      } catch (err) {
        console.error("source list failed", err);
        set((s) => {
          s.sources.status = "error";
          s.folders.status = "error";
        });
      }
    },
    loadPresets: async () => {
      // Presets load once, then live in the mutable `presets` field so local
      // edits and "Save as preset" can add/update them without a refetch. A
      // reload (the Explorer's refresh) leaves changes not yet written in place.
      set((s) => {
        s.presetsStatus = "loading";
      });
      try {
        const [data, choices] = await Promise.all([
          presetList(),
          presetBuiltInDefaultList(),
        ]);
        const first = !presetsListed;
        presetsListed = true;
        let seeded: string[] = [];
        set((s) => {
          mergePresets(s, data, choices);
          s.presetsStatus = "ready";
          if (first) seeded = seedPristineDefaults(s);
        });
        for (const id of seeded) deferSave(id);
      } catch (err) {
        console.error("preset list failed", err);
        set((s) => {
          s.presetsStatus = "error";
        });
      }
    },
    loadSchema: async () => {
      // The introspection schema JSON — run the introspection SQL and read the
      // single JSON cell, links and all.
      set((s) => {
        s.schema.status = "loading";
      });
      try {
        const json = await runSqlScalar(INTROSPECTION_SQL);
        set((s) => {
          s.schema = castDraft({
            status: "ready",
            json,
            ...readSchemaTables(json),
          });
        });
        // A search typed before the schema was in has been waiting for it.
        if (get().globalSearch) runGlobalSearch();
      } catch (err) {
        // No error UI this phase — console only (see plan non-goals).
        console.error("introspection query failed", err);
        set((s) => {
          s.schema.status = "error";
        });
      }
    },
    loadFieldMetadata: async () => {
      try {
        const rows = await metadataFieldList();
        const data = mergedFieldMetadata(rows ?? []);
        set((s) => {
          s.fieldMetadata = { status: "ready", data: castDraft(data) };
        });
      } catch (err) {
        // Every field shows, in its default place.
        console.error("field metadata list failed", err);
        set((s) => {
          s.fieldMetadata.status = "error";
        });
      }
    },
    setFieldHidden: (table, field, hidden) => {
      // Where that's what the app has anyway, the user's row says nothing:
      // a later release that changes the app's is then theirs too.
      const appHides = builtInField(table, field)?.visible === false;
      const visible = hidden === appHides ? null : !hidden;
      set((s) => {
        overrideField(s, table, field, { visible });
      });
      // With nothing left to show, the next field hidden should go away rather
      // than stay up, dimmed, under a toggle the user has no reason to recall.
      if (
        get().showHiddenFields &&
        !anyFieldHidden(selectEffectiveFieldMetadata(get()))
      ) {
        set((s) => {
          s.showHiddenFields = false;
        });
      }
      writeFieldMetadata(() =>
        metadataFieldSetVisible({ ...tableRef(table), field, visible }),
      );
    },
    moveField: (table, field, above, below) => {
      const s0 = get();
      const refs = tableFieldRefs(s0, table);
      const metadata = selectTableMetadata(s0, table);
      let orders = fieldMoveOrders(refs, metadata, field, above, below);
      // The first move on a table the user hasn't arranged writes the app's
      // order as well, which is theirs from then on.
      if (!isArranged(s0.fieldMetadata.data[table])) {
        orders = materializeFieldOrders(refs, metadata, orders);
      }
      if (orders.length === 0) return false;
      placeFields(table, orders);
      writeFieldMetadata(() =>
        metadataFieldSetOrder({ ...tableRef(table), orders }),
      );
      return true;
    },
    resetFieldArrangement: (table) => {
      if (!isArranged(get().fieldMetadata.data[table])) return;
      set((s) => {
        const fields = s.fieldMetadata.data[table] ?? {};
        for (const [key, row] of Object.entries(fields)) {
          row.order = null;
          if (overridesNothing(row)) delete fields[key];
        }
      });
      writeFieldMetadata(() => metadataFieldResetOrder(tableRef(table)));
    },
    setFieldQuerydown: (table, field, section, text) => {
      set((s) => {
        overrideField(s, table, field, { [section]: text });
      });
      const key = fieldQuerydownSaveKey(table, field, section);
      saves.defer(key, () =>
        writeFieldMetadata(() =>
          section === "display"
            ? metadataFieldSetDisplay({
                ...tableRef(table),
                field,
                display: text,
              })
            : metadataFieldSetSorting({
                ...tableRef(table),
                field,
                sorting: text,
              }),
        ),
      );
      if (text === null) saves.flush(key);
    },
    flushFieldQuerydown: (table, field, section) =>
      saves.flush(fieldQuerydownSaveKey(table, field, section)),
    setShowHiddenFields: (show) =>
      set((s) => {
        s.showHiddenFields = show;
      }),

    loadTableSettings: async () => {
      try {
        const rows = await metadataTableList();
        const data = mergedTableSettings(rows ?? []);
        set((s) => {
          s.tableSettings = { status: "ready", data: castDraft(data) };
        });
      } catch (err) {
        // Every table is listed, in name order, with the app's defaults.
        console.error("table settings list failed", err);
        set((s) => {
          s.tableSettings.status = "error";
        });
      }
    },
    setTableHidden: (table, hidden) => {
      set((s) => {
        overrideTable(s, table, { visible: !hidden });
        // As for fields: with nothing left hidden, the next table hidden goes
        // away rather than staying up, dimmed.
        if (!anyTableHidden(s.tableSettings.data)) s.showHiddenTables = false;
      });
      void writeTableSettings(() =>
        metadataTableSetVisible({ ...tableRef(table), visible: !hidden }),
      );
    },
    moveTable: (tables, table, above, below) => {
      const s0 = get();
      const settings = selectEffectiveTableSettings(s0);
      let orders = tableMoveOrders(tables, settings, table, above, below);
      // The first move on tables the user hasn't arranged writes the app's
      // order as well, which is theirs from then on: every table's, of every
      // schema, since the order is all or nothing.
      if (!tablesArranged(s0.tableSettings.data)) {
        orders = materializeTableOrders(
          s0.schema.allTables.map((t) => t.name),
          settings,
          orders,
        );
      }
      if (orders.length === 0) return false;
      set((s) => {
        for (const row of orders) {
          overrideTable(s, rowTable(row), { order: row.order });
        }
      });
      void writeTableSettings(() => metadataTableSetOrder({ orders }));
      return true;
    },
    resetTableArrangement: () => {
      if (!tablesArranged(get().tableSettings.data)) return;
      set((s) => {
        for (const table of Object.keys(s.tableSettings.data)) {
          overrideTable(s, table, { order: null });
        }
      });
      void writeTableSettings(() => metadataTableResetOrder());
    },
    setTableQuerydown: (table, setting, text) => {
      if ((get().tableSettings.data[table]?.[setting] ?? null) === text) return;
      set((s) => {
        overrideTable(s, table, { [setting]: text });
      });
      const key = tableQuerydownSaveKey(table, setting);
      const prelude =
        setting === "defaultTextSearch" || setting === "linkedRecordComparison";
      saves.defer(key, () => {
        // What's written is what's on screen when it goes out.
        const latest = get().tableSettings.data[table]?.[setting] ?? null;
        // The rows on screen were compiled under the prelude before it.
        if (prelude) rerunOpenPages();
        return writeTableSettings(() =>
          metadataTableSetQuerydown({
            ...tableRef(table),
            setting,
            text: latest,
          }),
        );
      });
      if (text === null) saves.flush(key);
    },
    flushTableQuerydown: (table, setting) =>
      saves.flush(tableQuerydownSaveKey(table, setting)),
    setShowHiddenTables: (show) =>
      set((s) => {
        s.showHiddenTables = show;
      }),

    loadComputedColumns: async () => {
      try {
        const rows = (await metadataComputedColumnList()) ?? [];
        const data = mergedComputedColumns(rows);
        set((s) => {
          s.computedColumns = { status: "ready", data: castDraft(data) };
        });
      } catch (err) {
        // Every table has the app's own computed columns, as the app has them.
        console.error("computed column list failed", err);
        set((s) => {
          s.computedColumns.status = "error";
        });
      }
    },
    addComputedColumn: (table, typed) => {
      const s0 = get();
      const name = availableComputedName(
        typed,
        takenComputedNames(s0.schema.allTables, s0.computedColumns.data, table),
      );
      const row: ComputedColumnRow = {
        ...tableRef(table),
        name,
        expression: "",
      };
      set((s) => {
        s.computedColumns.data = [...s.computedColumns.data, row];
      });
      appendField(
        table,
        { computedColumn: name },
        writeComputedColumn(() => metadataComputedColumnSet(row)),
      );
      return name;
    },
    setComputedColumnExpression: (table, name, expression) => {
      const stored = findComputedRow(get().computedColumns.data, table, name);
      if ((stored?.expression ?? null) === expression && stored) return;
      // One of the app's own, never customized, has no row to go back from.
      if (!stored && expression === null) return;
      set((s) => {
        s.computedColumns.data = withComputedExpression(
          s.computedColumns.data,
          table,
          name,
          expression,
        );
      });
      const key = computedColumnSaveKey(table, name);
      saves.defer(key, () => {
        // What's written is what's on screen when it goes out — unless the
        // column has gone in the meantime.
        const latest = findComputedRow(get().computedColumns.data, table, name);
        if (!latest) return Promise.resolve();
        // The rows on screen were compiled under the expression before it.
        rerunOpenPages();
        return writeComputedColumn(() => metadataComputedColumnSet(latest));
      });
      if (expression === null) saves.flush(key);
    },
    flushComputedColumn: (table, name) =>
      saves.flush(computedColumnSaveKey(table, name)),

    loadCustomComparisons: async () => {
      try {
        const rows = (await metadataCustomComparisonList()) ?? [];
        const data = mergedCustomComparisons(rows);
        set((s) => {
          s.customComparisons = { status: "ready", data: castDraft(data) };
        });
      } catch (err) {
        // Every table has the app's own comparisons, as the app has them.
        console.error("custom comparison list failed", err);
        set((s) => {
          s.customComparisons.status = "error";
        });
      }
    },
    addCustomComparison: (table, typed) => {
      const name = availableComparisonName(
        typed,
        takenComparisonNames(get().customComparisons.data, table),
      );
      const row: CustomComparisonRow = {
        ...tableRef(table),
        name,
        expression: "",
      };
      set((s) => {
        s.customComparisons.data = [...s.customComparisons.data, row];
      });
      void writeComparison(() => metadataCustomComparisonSet(row));
      return name;
    },
    setCustomComparisonExpression: (table, name, expression) => {
      const stored = findComparisonRow(
        get().customComparisons.data,
        table,
        name,
      );
      if (stored && (stored.expression ?? null) === expression) return;
      // One of the app's own, never customized, has no row to go back from.
      if (!stored && expression === null) return;
      set((s) => {
        s.customComparisons.data = withComparisonExpression(
          s.customComparisons.data,
          table,
          name,
          expression,
        );
      });
      const key = comparisonSaveKey(table, name);
      saves.defer(key, () => {
        // What's written is what's on screen when it goes out — unless the
        // comparison has gone in the meantime.
        const latest = findComparisonRow(
          get().customComparisons.data,
          table,
          name,
        );
        if (!latest) return Promise.resolve();
        // The rows on screen were compiled under the condition before it.
        rerunOpenPages();
        return writeComparison(() => metadataCustomComparisonSet(latest));
      });
      if (expression === null) saves.flush(key);
    },
    flushCustomComparison: (table, name) =>
      saves.flush(comparisonSaveKey(table, name)),

    loadContextualQueries: async () => {
      try {
        const data = mergedContextualQueries(await fetchContextualQueries());
        set((s) => {
          s.contextualQueries = { status: "ready", data: castDraft(data) };
        });
      } catch (err) {
        // A database without the table yet shows none.
        console.error("contextual query list failed", err);
        set((s) => {
          s.contextualQueries.status = "error";
        });
      }
    },
    addContextualQuery: (table, name, base) => {
      const s0 = get();
      const query = {
        id: newUuid(),
        tableName: table,
        name: name.trim() || DEFAULT_CONTEXTUAL_QUERY_NAME,
        definition: seedDefinition(s0.schema.tables, table, base),
      };
      set((s) => {
        s.contextualQueries.data = [...s.contextualQueries.data, query];
      });
      // The field's order refers to the query, so the query goes first.
      appendField(
        table,
        { contextualQuery: query.id },
        writeContextualQuery(() => insertContextualQuery(query)),
      );
      return query.id;
    },
    renameContextualQuery: (id, name) => {
      const trimmed = name.trim();
      const query = selectContextualQuery(get(), id);
      if (!query || trimmed === "" || trimmed === query.name) return;
      patchContextualQuery(id, () => ({ name: trimmed }));
      void writeQueryOrOverride(id, () =>
        writeContextualQueryName(id, trimmed),
      );
    },
    setContextualQuerySection: (id, section, text) => {
      patchContextualQuery(id, (q) => ({
        definition: withSectionText(q.definition, section, text),
      }));
      saves.defer(contextualQuerySaveKey(id), () =>
        writeQueryOrOverride(id, (row) =>
          row.definition
            ? writeContextualQueryDefinition({
                id,
                definition: row.definition,
              })
            : Promise.resolve(),
        ),
      );
    },
    flushContextualQuery: (id) => saves.flush(contextualQuerySaveKey(id)),
    setContextualQueryBase: (id, base) => {
      const query = selectContextualQuery(get(), id);
      if (!query || query.definition.base.trim() === base) return;
      const definition = seedDefinition(
        get().schema.tables,
        query.tableName,
        base,
      );
      patchContextualQuery(id, () => ({ definition }));
      // Anything held back was about the old table: this replaces it.
      saves.cancel(contextualQuerySaveKey(id));
      void writeQueryOrOverride(id, () =>
        writeContextualQueryDefinition({ id, definition }),
      );
    },
    removeContextualQuery: (id) => {
      // One of the app's is hidden, or reset, but never removed.
      if (builtInContextualQuery(id)) return;
      saves.cancel(contextualQuerySaveKey(id));
      set((s) => {
        s.contextualQueries.data = s.contextualQueries.data.filter(
          (query) => query.id !== id,
        );
      });
      void writeContextualQuery(() => deleteContextualQuery(id));
    },
    resetContextualQuery: (id) => {
      if (!builtInContextualQuery(id)) return;
      // What's held back is replaced by what's written now: the state the
      // override is left in.
      const key = contextualQuerySaveKey(id);
      const pending = saves.has(key);
      saves.cancel(key);
      const overridden = selectContextualQueryRow(get(), id) !== undefined;
      if (!overridden && !pending) return;
      set((s) => {
        s.contextualQueries.data = s.contextualQueries.data.filter(
          (row) => row.id !== id,
        );
      });
      void writeQueryOrOverride(id, () => Promise.resolve());
    },
    resetContextualQueryDefinition: (id) => {
      if (!builtInContextualQuery(id)) return;
      const key = contextualQuerySaveKey(id);
      const pending = saves.has(key);
      saves.cancel(key);
      const rewritten = selectContextualQueryRow(get(), id)?.definition != null;
      if (!rewritten && !pending) return;
      patchContextualQuery(id, () => ({ definition: null }));
      void writeQueryOrOverride(id, () => Promise.resolve());
    },
    openContextualQueryTab: (besideTabId, id, value) => {
      const query = selectContextualQuery(get(), id);
      if (!query) return;
      const beside = get().tabs.findIndex((t) => t.id === besideTabId);
      openUnsavedTab(
        contextTabDefinition(
          query.definition,
          selectEffectivePresets(get()),
          value,
        ),
        { index: beside === -1 ? undefined : beside + 1, name: query.name },
      );
    },
    loadRatings: () => {
      // Loaded once and kept: the table is a fixed vocabulary, not a query
      // result. "In flight" is indistinguishable from "hasn't started" in a
      // `ResourceStatus`, so the guard is a local flag — and it's cleared on a
      // failure, leaving the next raise of the menu free to try again.
      const s = get();
      if (ratingsLoading || s.ratings.status === "ready") return;
      const schemaJson = s.schema.json;
      if (schemaJson === undefined) return;
      ratingsLoading = true;
      void fetchRatings(schemaJson)
        .then((data) => {
          set((draft) => {
            draft.ratings = { status: "ready", data: castDraft(data) };
          });
        })
        .catch((err) => {
          console.error("rating list failed", err);
          set((draft) => {
            draft.ratings.status = "error";
          });
        })
        .finally(() => {
          ratingsLoading = false;
        });
    },
    loadSettings: async () => {
      try {
        const list = await settingList();
        set((s) => {
          s.settingOverrides = castDraft(
            keepIfEqual(
              get().settingOverrides,
              overridesFromEntries(list ?? []),
            ),
          );
        });
      } catch (err) {
        console.error("setting list failed", err);
      }
    },
    refetchSources: () => {
      void actions.loadSources();
      void actions.loadPresets();
    },
    refreshLive: refreshTopic,

    toggleSidebar: () => actions.setSidebarOpen(!get().sidebarOpen),
    setSidebarOpen: (open) => {
      set((s) => {
        s.sidebarOpen = open;
      });
      persistSidebar(env, open);
    },
    setExplorerWidth: (px) =>
      set((s) => {
        s.explorerWidth = clampExplorerWidth(px);
      }),
    commitExplorerWidth: () => persistExplorerWidth(env, get().explorerWidth),
    setTheme: (pref) => {
      set((s) => {
        s.theme = pref;
      });
      persistTheme(env, pref);
      applyThemeToDocument(pref, env);
    },
    setAudioQuality: (pref) => {
      set((s) => {
        s.audioQuality = pref;
      });
      persistAudioQuality(env, pref);
      audio?.logSettings();
    },
    setFindOption: (option, on) => {
      set((s) => {
        s.findOptions[option] = on;
      });
      persistFindOptions(env, get().findOptions);
    },
    openTab: (source) => openSource(source),
    openShortcutsTab: () => {
      set((s) => {
        // A singleton: a second request focuses the tab that's already open.
        if (!s.tabs.some((t) => t.kind === "shortcuts")) {
          s.tabs.push({
            kind: "shortcuts",
            id: SHORTCUTS_TAB_ID,
            name: SHORTCUTS_TAB_NAME,
          });
        }
        s.activeTabId = SHORTCUTS_TAB_ID;
      });
    },
    closeTab,
    selectTab: (id) =>
      set((s) => {
        s.activeTabId = id;
      }),
    stepTabSwitcher: (delta) =>
      set((s) => {
        const sw = s.tabSwitcher;
        if (sw) {
          sw.index = (sw.index + delta + sw.order.length) % sw.order.length;
        } else if (s.tabHistory.length >= 2) {
          const n = s.tabHistory.length;
          s.tabSwitcher = {
            order: [...s.tabHistory],
            index: (delta + n) % n,
          };
        }
      }),
    setTabSwitcherIndex: (index) =>
      set((s) => {
        if (s.tabSwitcher) s.tabSwitcher.index = index;
      }),
    commitTabSwitcher: (index) =>
      set((s) => {
        const sw = s.tabSwitcher;
        if (!sw) return;
        s.tabSwitcher = null;
        const id = sw.order[index ?? sw.index];
        if (id !== undefined && s.tabs.some((t) => t.id === id)) {
          s.activeTabId = id;
        }
      }),
    cancelTabSwitcher: () =>
      set((s) => {
        s.tabSwitcher = null;
      }),
    reorderTab: (id, toIndex) => {
      set((s) => {
        const from = s.tabs.findIndex((t) => t.id === id);
        if (from === -1) return;
        const clamped = Math.max(0, Math.min(toIndex, s.tabs.length - 1));
        if (from === clamped) return;
        const [moved] = s.tabs.splice(from, 1);
        s.tabs.splice(clamped, 0, moved);
      });
    },
    toggleFolderExpanded: (id) => {
      const next = new Set(get().expandedFolders);
      if (!next.delete(id)) next.add(id);
      set((s) => {
        s.expandedFolders = next;
      });
      persistExpandedFolders(env, next);
    },
    collapseAllFolders: () => {
      if (get().expandedFolders.size === 0) return;
      const next = new Set<string>();
      set((s) => {
        s.expandedFolders = next;
      });
      persistExpandedFolders(env, next);
    },
    newFolder: (parent) => {
      const s0 = get();
      const folder = {
        id: newUuid(),
        name: "New folder",
        parent,
        position: topPosition(s0.sources.data, s0.folders.data, parent),
      };
      // Inserted optimistically, its name up for editing at once.
      set((s) => {
        s.folders.data = [folder, ...s.folders.data];
        s.renamingTreeItem = { kind: "folder", id: folder.id };
      });
      if (parent !== null) expandFolder(parent);
      expandFolder(folder.id);
      void folderAdd(folder).catch((err) => {
        console.error("folder add failed", err);
        void actions.loadSources();
      });
    },
    addQuery: (parent) => {
      if (parent !== null) expandFolder(parent);
      set((s) => {
        s.renamingTreeItem = null;
        s.newTreeQuery = { folder: parent };
      });
    },
    commitNewTreeQuery: (name) => {
      const pending = get().newTreeQuery;
      if (!pending) return;
      set((s) => {
        s.newTreeQuery = null;
      });
      const trimmed = name.trim();
      if (trimmed === "") return;
      const id = openUnsavedTab(definitionForBase("track", get().presets), {
        folder: pending.folder,
        pristine: true,
        name: trimmed,
      });
      actions.saveQuery(id);
      actions.focusBuilderSection(id, "filter");
    },
    cancelNewTreeQuery: () =>
      set((s) => {
        s.newTreeQuery = null;
      }),
    addPlaylist: (parent) =>
      void (async () => {
        // Not opened: an empty playlist has nothing to show yet. It's filled
        // from other pages, by dropping tracks on it in the explorer. Its name
        // is up for editing there instead, as a new folder's is.
        const source = await createPlaylist(
          {
            name: nowName(),
            folder: parent,
            definition: newPlaylistDefinition(get().presets),
          },
          [],
          false,
        );
        if (!source) return;
        set((s) => {
          s.renamingTreeItem = { kind: "source", id: source.id };
        });
      })(),
    beginTreeRename: (item) =>
      set((s) => {
        s.renamingTreeItem = item;
      }),
    commitTreeRename: (item, name) => {
      const trimmed = name.trim();
      const list =
        item.kind === "folder" ? get().folders.data : get().sources.data;
      const current = list.find((x) => x.id === item.id);
      set((s) => {
        if (
          s.renamingTreeItem?.kind === item.kind &&
          s.renamingTreeItem.id === item.id
        ) {
          s.renamingTreeItem = null;
        }
      });
      if (!current || trimmed === "" || trimmed === current.name) return;
      set((s) => {
        const entry =
          item.kind === "folder"
            ? s.folders.data.find((x) => x.id === item.id)
            : s.sources.data.find((x) => x.id === item.id);
        if (entry) entry.name = trimmed;
      });
      const renamed =
        item.kind === "folder"
          ? folderRename({ id: item.id, name: trimmed })
          : sourceRename({ id: item.id, name: trimmed });
      // An open tab of the source goes by its name too.
      if (item.kind === "source") {
        editPageTab(item.id, (t) => {
          t.name = trimmed;
        });
      }
      void renamed.catch((err) => {
        console.error(`${item.kind} rename failed`, err);
        void actions.loadSources();
      });
    },
    cancelTreeRename: () =>
      set((s) => {
        s.renamingTreeItem = null;
      }),
    deleteFolder: (id) => {
      const { sources, folders } = get();
      const tree = buildTree(sources.data, folders.data);
      const doomed = subtreeIds(tree, { kind: "folder", id });
      const doomedSources = sources.data.filter((q) => doomed.has(q.id));
      // Deepest folders first, so none is deleted while it still has children.
      const depth = (f: SourceFolder): number => {
        const parent = folders.data.find((x) => x.id === f.parent);
        return parent && doomed.has(parent.id) ? 1 + depth(parent) : 0;
      };
      const doomedFolders = folders.data
        .filter((f) => doomed.has(f.id))
        .sort((a, b) => depth(b) - depth(a));
      for (const q of doomedSources) deleteSource(q.id, q.kind);
      set((s) => {
        s.folders.data = s.folders.data.filter((f) => !doomed.has(f.id));
      });
      for (const f of doomedFolders) {
        if (get().expandedFolders.has(f.id)) actions.toggleFolderExpanded(f.id);
      }
      void (async () => {
        for (const f of doomedFolders) await folderDelete({ id: f.id });
      })().catch((err) => {
        console.error("folder delete failed", err);
        void actions.loadSources();
      });
    },
    moveTreeItem: (item, target) => {
      const { sources, folders } = get();
      const placements = movePlacements(
        buildTree(sources.data, folders.data),
        storedPositions(sources.data, folders.data),
        item,
        target,
      );
      if (placements.length === 0) return false;
      // Dropped into a folder that had nothing to show: open it, so the item
      // doesn't vanish from sight.
      const emptyFolder =
        target.kind === "into" &&
        !sources.data.some((q) => q.parent === target.folder) &&
        !folders.data.some((f) => f.parent === target.folder);
      applyPlacementsLocally(placements);
      if (emptyFolder) expandFolder(target.folder);
      void sourceArrange({ placements }).catch((err) => {
        console.error("source arrange failed", err);
        void actions.loadSources();
      });
      return true;
    },
    setSchemaJson: (json) =>
      set((s) => {
        s.schema = castDraft({
          status: "ready",
          json,
          ...readSchemaTables(json),
        });
      }),
    runQuery,
    ensureRun: (tabId) => {
      if (!autoRun.has(tabId) && !selectIsPristine(get(), tabId)) {
        runQuery(tabId);
      }
    },
    setResults: (tabId, result, lineage, refresh) => {
      setTabResult(tabId, result, refresh ?? false);
      if (lineage) {
        set((s) => {
          pageDraft(s, tabId).lineage = castDraft(lineage);
        });
        // As the lineage analysis does once it lands on playable rows.
        if (lineage.trackIdColumn !== undefined) relocateTracks(tabId);
      }
    },
    setResultRow: (tabId, index, values) => {
      const result = get().pages[tabId]?.result;
      if (!result) return;
      // A one-row table built by type-inferring each raw value, exactly the
      // shape a real re-read hands `QueryResult.patchRow` (see
      // `query/rowDml.ts`). Dev/test-only, so honest Arrow *types* don't matter
      // here — only the values, which dispatch on at runtime regardless of
      // what TS infers for the array. A list column is built explicitly
      // (`oneRowListVector`) rather than through `vectorFromArray`'s own list
      // inference, which is unreliable for a single-row `Utf8` list — its
      // dictionary-encoded child type fails its own self-comparison.
      const vectors: Record<string, arrow.Vector> = {};
      result.columns.forEach((col, i) => {
        vectors[String(i)] = col.isList
          ? oneRowListVector((values[i] as readonly string[] | undefined) ?? [])
          : arrow.vectorFromArray([values[i]] as unknown as string[]);
      });
      const table = new arrow.Table(vectors);
      patchRow(tabId, index, table, 0, runTokens.get(tabId));
    },
    setTabDefinitions: (tabId, saved, live) => {
      editQueryTab(tabId, (t) => {
        t.saved = saved;
        t.live = cloneDefinition(live);
      });
    },

    setResultsScroll: (tabId, offset) =>
      set((s) => {
        // Not `pageDraft`: this is written as a tab is left, which a tab being
        // *closed* also is — and a closed tab's page shouldn't come back.
        const page = s.pages[tabId];
        if (page) page.scrollOffset = offset;
      }),
    setMultiSelect: (tabId, on) =>
      set((s) => {
        const page = pageDraft(s, tabId);
        page.multiSelect = on;
        // Range mode belongs to the one multi-select session.
        if (!on) page.rangeSelect = false;
      }),
    setRangeSelect: (tabId, on) =>
      set((s) => {
        const page = s.pages[tabId];
        if (page?.multiSelect) page.rangeSelect = on;
      }),
    clickRow: (tabId, index, mods) => {
      const page = get().pages[tabId];
      const next =
        // Range mode gives a plain click a Shift click's meaning, except that
        // the range adds to what was selected before it rather than replacing
        // it, as Shift alone would.
        page?.multiSelect && page.rangeSelect && !mods.shift && !mods.ctrl
          ? rangedSelection(page.selection, index)
          : clickedSelection(page?.selection, index, {
              shift: mods.shift,
              // Multi-select mode gives a plain click the Ctrl click's
              // meaning, which is the whole point of it: a touch device has
              // no Ctrl to hold.
              toggle: mods.ctrl || (page?.multiSelect ?? false),
            });
      set((s) => {
        pageDraft(s, tabId).selection = castDraft(next);
      });
    },
    openRow: (tabId, index) => {
      const state = get();
      const base = selectResultBase(state, tabId);
      const record = selectRowRecords(state, tabId, index).find(
        (r) => r.table === base,
      );
      const navigation = openNavigationFor(base);
      if (record && navigation) {
        actions.navigateRecords(tabId, navigation, [record]);
      } else {
        // Only track-based rows carry an id; on any other row this does nothing.
        playRow(tabId, index);
      }
    },
    openSelectedRow: (tabId) => {
      const selection = get().pages[tabId]?.selection;
      if (!selection || selection.rows.size === 0) return;
      const row = selection.rows.has(selection.lead)
        ? selection.lead
        : Math.min(...selection.rows);
      actions.openRow(tabId, row);
    },
    moveRowSelection: (tabId, forward, extend) => {
      const page = get().pages[tabId];
      const next = steppedSelection(
        page?.selection,
        page?.result?.rowCount ?? 0,
        forward,
        extend,
      );
      if (!next) return;
      set((s) => {
        pageDraft(s, tabId).selection = castDraft(next);
        s.rowReveal = { tabId, row: next.lead, seq: ++revealSeq };
      });
    },
    selectEdgeRow: (tabId, last) => {
      const rowCount = get().pages[tabId]?.result?.rowCount ?? 0;
      if (rowCount === 0) return;
      const row = last ? rowCount - 1 : 0;
      set((s) => {
        pageDraft(s, tabId).selection = castDraft(singleRow(row));
        s.rowReveal = { tabId, row, seq: ++revealSeq };
      });
    },

    selectAllRows: (tabId) => {
      const next = allRows(get().pages[tabId]?.result?.rowCount ?? 0);
      if (!next) return;
      set((s) => {
        pageDraft(s, tabId).selection = castDraft(next);
      });
    },
    clearRowSelection: (tabId) => {
      const prev = get().pages[tabId]?.selection;
      if (!prev || prev.rows.size === 0) return;
      const next = clearedSelection(prev);
      set((s) => {
        pageDraft(s, tabId).selection = castDraft(next);
      });
    },

    setRecordEditorRecords,
    openRecordEditor: (tabId, table, records) => {
      setRecordEditorRecords(tabId, table, records);
      if (!get().pages[tabId]?.recordEditor) return;
      requestRecordEditorFocus(tabId);
    },
    editSelectedRows: (tabId) => {
      const state = get();
      const rows = [...selectRowSelection(state, tabId)].sort((a, b) => a - b);
      const records = rows.flatMap((row) =>
        selectRowRecords(state, tabId, row),
      );
      const table = records[0]?.table;
      if (table === undefined) return;
      actions.openRecordEditor(
        tabId,
        table,
        records.filter((record) => record.table === table),
      );
    },
    pushRecordEditor: (tabId, table, records) => {
      const current = get().pages[tabId]?.recordEditor;
      const distinct = distinctRecords(records);
      if (!current) {
        actions.openRecordEditor(tabId, table, distinct);
        return;
      }
      if (distinct.length === 0) return;
      set((s) => {
        pageDraft(s, tabId).recordEditor = castDraft({
          table,
          records: distinct,
          back: [
            ...(current.back ?? []),
            { table: current.table, records: current.records },
          ],
        });
      });
      requestRecordEditorFocus(tabId);
    },
    popRecordEditor: (tabId) => {
      const current = get().pages[tabId]?.recordEditor;
      const back = current?.back ?? [];
      const previous = back[back.length - 1];
      if (!previous) return;
      set((s) => {
        pageDraft(s, tabId).recordEditor = castDraft({
          ...previous,
          back: back.slice(0, -1),
        });
      });
      requestRecordEditorFocus(tabId);
    },
    closeRecordEditor: (tabId) =>
      set((s) => {
        const page = s.pages[tabId];
        if (page) page.recordEditor = null;
      }),
    openNewRecord: (tabId) => {
      const table = selectNewRecordTable(get(), tabId);
      if (table === undefined) return;
      // With nothing selected, the editor stays where it's put (see
      // `resyncRecordEditors`).
      sweptSelections.add(tabId);
      const selection = get().pages[tabId]?.selection;
      set((s) => {
        const page = pageDraft(s, tabId);
        page.recordEditor = castDraft({ table, records: [{ table, key: [] }] });
        if (selection && selection.rows.size > 0) {
          page.selection = castDraft(clearedSelection(selection));
        }
      });
    },
    recordCreated: (tabId, table, key) => {
      const editor = get().pages[tabId]?.recordEditor;
      if (editor) {
        // The draft is wherever the user has left it: on top, ordinarily, but
        // they may have gone on into one of its records while it saved.
        const adopt = (entry: RecordEditorEntry): RecordEditorEntry =>
          entry.table === table &&
          entry.records.length === 1 &&
          isNewRecord(entry.records[0])
            ? { table, records: [{ table, key }] }
            : entry;
        set((s) => {
          const page = s.pages[tabId];
          if (!page) return;
          page.recordEditor = castDraft({
            ...adopt(editor),
            back: editor.back?.map(adopt),
          });
        });
      }
      // The same query, so the rows land as a refresh, which keeps the place
      // in them.
      runQuery(tabId);
    },
    toggleRecordEditor: (tabId, editorFocused) => {
      if (get().pages[tabId]?.recordEditor && editorFocused) {
        actions.closeRecordEditor(tabId);
      } else {
        actions.focusRecordEditor(tabId);
      }
    },
    focusRecordEditor: (tabId) => {
      if (!get().pages[tabId]?.recordEditor) actions.editSelectedRows(tabId);
      if (!get().pages[tabId]?.recordEditor) return;
      requestRecordEditorFocus(tabId);
    },
    clearRecordEditorFocus: () =>
      set((s) => {
        s.recordEditorFocus = undefined;
      }),
    resyncRecordEditors,
    runRecordDml: (tabId, records, operations) => {
      // One row per record the form was editing — the same row can stand for
      // two of them (a query joining a record to itself), and re-reading it
      // twice would be pointless.
      const indexes = new Set<number>();
      for (const record of records) {
        // A record being created has no row yet; the page re-runs once it
        // exists (`recordCreated`).
        if (isNewRecord(record)) continue;
        const index = selectRowForRecord(get(), tabId, record);
        if (index !== undefined) indexes.add(index);
      }
      return runDmlForRows(
        operations,
        [...indexes].map((index) => ({ tabId, index })),
      ).then((result) => {
        reloadWrittenTables(
          operations.map((op) =>
            qualifiedTableName(op.schema ?? CURRENT_SCHEMA, op.table),
          ),
        );
        return result;
      });
    },
    rateTracks: (tabId, records, ratingId) => {
      // A row can carry the same track twice (a query joining a track to
      // itself), and a record with no key names nothing to update.
      const targets: RecordRef[] = [];
      for (const record of records) {
        if (record.key.length === 0) continue;
        if (!targets.some((seen) => sameRecord(seen, record))) {
          targets.push(record);
        }
      }
      if (targets.length === 0) return;
      const operations = ratingUpdates(
        targets.map((record) => record.key),
        ratingId,
      );
      void actions
        .runRecordDml(tabId, targets, operations)
        .catch((err) => console.error("rating update failed", err));
    },
    requestRate: (tabId, records) => {
      const tracks = records.filter(
        (record) => record.table === "track" && record.key.length > 0,
      );
      if (tracks.length === 0) return;
      actions.loadRatings();
      set((d) => {
        d.pendingRate = { tabId, records: castDraft(tracks) };
      });
    },
    confirmRate: (ratingId) => {
      const pending = get().pendingRate;
      if (!pending) return;
      set((s) => {
        s.pendingRate = null;
      });
      actions.rateTracks(pending.tabId, pending.records, ratingId);
    },
    cancelRate: () =>
      set((s) => {
        s.pendingRate = null;
      }),
    requestFindCover: (tabId, records) => {
      const ids = [
        ...new Set(
          records
            .filter((record) => record.table === "album")
            .map((record) => record.key.find((k) => k.column === "id")?.value)
            .filter((id): id is string => id !== undefined),
        ),
      ];
      if (ids.length === 0) return;
      const run = ++coverSearchRuns;
      set((s) => {
        s.coverSearch = {
          run,
          tabId,
          albums: ids.map((id): CoverSearchAlbum => ({
            id,
            title: null,
            current: null,
            status: "waiting",
            cover: null,
            source: null,
            error: null,
          })),
          loaded: false,
          refetch: false,
          folder: true,
          trackMetadata: true,
          phase: "choosing",
        };
      });
      fetchAlbumSummaries(ids).then(
        (summaries) =>
          set((s) => {
            if (s.coverSearch?.run !== run) return;
            for (const album of s.coverSearch.albums) {
              const summary = summaries.get(album.id);
              album.title = summary?.title ?? null;
              album.current = summary?.cover ?? null;
            }
            s.coverSearch.loaded = true;
          }),
        (err: unknown) => {
          console.error("album summaries fetch failed", err);
          // Unread, every album is searched for: none is known to have one.
          set((s) => {
            if (s.coverSearch?.run === run) s.coverSearch.loaded = true;
          });
        },
      );
    },
    setCoverSearchChannel: (channel, on) =>
      set((s) => {
        if (s.coverSearch?.phase !== "choosing") return;
        s.coverSearch[channel] = on;
      }),
    setCoverSearchRefetch: (on) =>
      set((s) => {
        if (s.coverSearch?.phase !== "choosing") return;
        s.coverSearch.refetch = on;
      }),
    startCoverSearch: async () => {
      const search = get().coverSearch;
      if (!search || search.phase !== "choosing") return;
      if (!search.folder && !search.trackMetadata) return;
      const albums = coverSearchAlbums(search);
      if (albums.length === 0) return;
      const { run, tabId, folder, trackMetadata } = search;
      set((s) => {
        if (s.coverSearch) s.coverSearch.phase = "searching";
      });
      const albumOf = (
        s: { coverSearch: AppState["coverSearch"] },
        id: string,
      ) =>
        s.coverSearch?.run === run
          ? s.coverSearch.albums.find((a) => a.id === id)
          : undefined;
      let changed = false;
      for (const { id } of albums) {
        // Closed: the search stops, but what it's already written still
        // needs showing.
        if (get().coverSearch?.run !== run) break;
        set((s) => {
          const album = albumOf(s, id);
          if (album) album.status = "searching";
        });
        try {
          const found = await albumFindCover({
            albumId: id,
            folder,
            trackMetadata,
          });
          changed ||= found.cover !== null && !found.unchanged;
          set((s) => {
            const album = albumOf(s, id);
            if (!album) return;
            album.status =
              found.cover === null
                ? "notFound"
                : found.unchanged
                  ? "unchanged"
                  : "found";
            album.cover = found.cover;
            album.source = found.source;
          });
        } catch (err) {
          set((s) => {
            const album = albumOf(s, id);
            if (!album) return;
            album.status = "failed";
            album.error = err instanceof Error ? err.message : String(err);
          });
        }
      }
      if (changed) {
        // The covers show wherever albums do: the page they were chosen on,
        // any other page, the now-playing bar, and the record editors — all
        // read again while the dialog still says how the search went.
        for (const t of get().tabs) {
          if (
            (t.kind === "query" || t.kind === "playlist") &&
            (t.id === tabId || !selectIsPristine(get(), t.id))
          ) {
            runQuery(t.id);
          }
        }
        const playing = get().currentTrack;
        if (playing) void loadMetadata(playing.id);
        set((s) => {
          s.coverWrites += 1;
        });
      }
      set((s) => {
        if (s.coverSearch?.run === run) s.coverSearch.phase = "done";
      });
    },
    closeCoverSearch: () =>
      set((s) => {
        s.coverSearch = null;
      }),
    setRecordSidebarWidth: (px) =>
      set((s) => {
        s.recordSidebarWidth = clampRecordSidebarWidth(px);
      }),
    commitRecordSidebarWidth: () =>
      persistRecordSidebarWidth(env, get().recordSidebarWidth),

    playRow,
    playTrackAlone,
    queueRows: (tabId, rows, place) => {
      const s = get();
      const tracks: QueuedTrack[] = [...rows]
        .sort((a, b) => a - b)
        .flatMap((row) => {
          const id = selectTrackIdAt(s, tabId, row);
          return id === undefined
            ? []
            : [{ id, sourceTabId: tabId, rowIndex: row }];
        });
      if (tracks.length === 0) return;
      setQueue(enqueue(s.queuedTracks, tracks, place));
    },
    queueTracks: (ids, place) => {
      const tracks: QueuedTrack[] = [...new Set(ids)].map((id) => ({
        id,
        sourceTabId: null,
        rowIndex: null,
      }));
      if (tracks.length === 0) return;
      setQueue(enqueue(get().queuedTracks, tracks, place));
    },
    unqueueRows: (tabId, rows) => {
      const s = get();
      setQueue(dequeue(s.queuedTracks, selectTrackIdsOfRows(s, tabId, rows)));
    },
    unqueueTracks: (ids) => setQueue(dequeue(get().queuedTracks, ids)),
    toggleQueuedRow: (tabId, index) => {
      const s = get();
      const id = selectTrackIdAt(s, tabId, index);
      if (id === undefined) return;
      const selection = selectRowSelection(s, tabId);
      const rows = selection.has(index) ? selection : [index];
      if (s.queuedTracks.some((track) => track.id === id)) {
        actions.unqueueRows(tabId, rows);
      } else {
        actions.queueRows(tabId, rows, "last");
      }
    },
    clearQueue: () => setQueue([]),
    togglePlayPause: () => {
      if (!audio || !get().currentTrack) return;
      if (audio.isPlaying) audio.pause();
      else audio.play();
      syncTransport();
    },
    skipNext: () => {
      audio?.skipNext();
      syncTransport();
    },
    skipPrevious: () => {
      audio?.skipPrevious();
      syncTransport();
    },
    seekBy: (offset) => {
      if (!audio || !get().currentTrack) return;
      audio.seek(audio.position + offset);
      syncTransport();
    },
    seek: (seconds) => {
      if (!audio || !get().currentTrack) return;
      audio.seek(seconds);
      syncTransport();
    },
    stopPlayback: () => {
      // Dismissing a track counts as finishing it only if it played at least
      // halfway; log that before the teardown resets the position it's read from.
      const ct = get().currentTrack;
      if (ct && audio?.pastHalfway) logPlay(ct.id);
      clearNowPlaying();
    },
    locateCurrentTrack: () => {
      const ct = get().currentTrack;
      const source = ct?.sourceTabId;
      if (
        !ct ||
        source == null ||
        ct.rowIndex === null ||
        !selectTab(get(), source)
      ) {
        return;
      }
      const row = ct.rowIndex;
      set((s) => {
        s.activeTabId = source;
        // The playing row alone, anchored there like a click on it, so the
        // arrow keys step on from it.
        pageDraft(s, source).selection = castDraft(singleRow(row));
        s.rowReveal = { tabId: source, row, seq: ++revealSeq };
      });
    },
    rateSelectedTracksMostCommon: (tabId) => {
      const state = get();
      const tracks = [...selectRowSelection(state, tabId)]
        .sort((a, b) => a - b)
        .flatMap((row) => selectRowRecords(state, tabId, row))
        .filter((record) => record.table === "track");
      if (tracks.length === 0) return;
      void withMostCommonRating((ratingId) =>
        actions.rateTracks(tabId, tracks, ratingId),
      );
    },
    ratePlayingTrackMostCommon: () => {
      const id = get().currentTrack?.id;
      if (id === undefined) return;
      void withMostCommonRating((ratingId) => ratePlayingTrack(id, ratingId));
    },
    stepPlayingTrackRating: (direction) => {
      const id = get().currentTrack?.id;
      if (id === undefined) return;
      void (async () => {
        const [ratings, current] = await Promise.all([
          ensureRatings(),
          fetchTrackRatingId(id),
        ]);
        // No rating can be stepped from a track that couldn't be read.
        if (ratings === undefined || current === undefined) return;
        const next = stepRating(ratings, current, direction);
        if (next !== undefined) ratePlayingTrack(id, next);
      })();
    },
    seedNowPlaying: (track, playback) =>
      set((s) => {
        s.currentTrack = track;
        s.playback = castDraft(playback);
      }),

    saveQuery: (tabId) => {
      const t = selectQueryTab(get(), tabId);
      if (!t) return;
      if (t.persisted) {
        // A retry: the edits would be saved anyway once the app went quiet,
        // but the user has asked for it now.
        deferSave(tabId);
        saves.flush(tabId);
        return;
      }
      // An unsaved query is added to the top of its folder, named for the
      // moment it was saved. Optimistically: it's in the explorer and saved
      // from here on, and back to unsaved if the backend turns it down. The
      // add goes through the same queue as the saves that follow it, so none
      // of those can overtake it.
      const now = nowEpoch();
      const { sources, folders } = get();
      // The tab is named by its source id; the query row it wraps gets an id
      // of its own.
      const stored = withoutPresets(t.live, isUnsavedPreset, emptyDefinition());
      const query: Source = {
        id: tabId,
        kind: "query",
        name: t.name || nowName(),
        createdAt: now,
        modifiedAt: now,
        lastPlay: now,
        definition: definitionToStored(stored),
        parent: t.folder,
        position: topPosition(sources.data, folders.data, t.folder),
        queryId: newUuid(),
        playlistId: null,
      };
      set((s) => {
        s.sources.data = [query, ...s.sources.data];
      });
      if (t.folder !== null) expandFolder(t.folder);
      editQueryTab(tabId, (x) => {
        x.name = query.name;
        x.saved = stored;
        x.persisted = true;
      });
      saves.defer(tabId, () =>
        queryAdd(query).catch((err) => {
          console.error("query save failed", err);
          saves.cancel(tabId);
          set((s) => {
            s.sources.data = s.sources.data.filter((q) => q.id !== tabId);
          });
          editQueryTab(tabId, (x) => {
            x.name = t.name;
            x.persisted = false;
          });
        }),
      );
      saves.flush(tabId);
    },
    duplicateQuery: (id) => {
      // Open a new *unsaved* tab copied from the source's working copy.
      // Nothing is written to the backend until the user saves it; it stays
      // out of the Sources list meanwhile. A query that isn't open (duplicated
      // from the explorer) is copied as saved.
      const source = selectQueryTab(get(), id);
      if (source) {
        openUnsavedTab(cloneDefinition(source.live));
        return;
      }
      const saved = get().sources.data.find((q) => q.id === id);
      if (saved) openUnsavedTab(definitionFromStored(saved.definition));
    },
    duplicatePlaylist: (id) => {
      const playlistId = playlistIdOf(id);
      if (playlistId === undefined) return;
      const listed = get().sources.data.find((x) => x.id === id);
      const t = selectPageTab(get(), id);
      const name = t?.name ?? listed?.name;
      if (name === undefined) return;
      // The working definition when it's open: its edits may not have been
      // written yet.
      const definition =
        t?.kind === "playlist"
          ? withoutPresets(t.live, isUnsavedPreset, t.saved)
          : playlistDefinitionFromStored(listed?.definition ?? "");
      // In the original's write queue, so the entries read are the ones every
      // write already queued to it has left.
      void entryWrites
        .run(id, async () => {
          const entries = await fetchPlaylistEntries(playlistId);
          await createPlaylist(
            { name, folder: listed?.parent ?? null, definition },
            entries.map(({ track, position }) => ({ track, position })),
          );
        })
        .catch((err) => console.error("playlist duplicate failed", err));
    },
    convertToPlaylist: (tabId) => {
      const s = get();
      const t = selectQueryTab(s, tabId);
      const result = s.pages[tabId]?.result;
      if (!t || !result || !selectCanConvertToPlaylist(s, tabId)) return;
      // Every row that holds a track, in the order shown. (A row without one,
      // from an outer join, has nothing to list.) `entryAt` is the entry each
      // row becomes, which is also its row on the playlist's page.
      const tracks: string[] = [];
      const entryAt: (number | undefined)[] = [];
      for (let row = 0; row < result.rowCount; row++) {
        const id = selectTrackIdAt(s, tabId, row);
        if (id !== undefined) {
          entryAt[row] = tracks.length;
          tracks.push(id);
        }
      }
      const positions = sequentialPositions(tracks.length);
      // An unsaved query has no name to give it, and no folder yet: it's named
      // for the moment, as a new playlist is, and goes at the top level.
      const listed = t.persisted
        ? s.sources.data.find((x) => x.id === tabId)
        : undefined;
      void createPlaylist(
        {
          name: t.persisted ? t.name : nowName(),
          folder: listed?.parent ?? null,
          definition: playlistDefinitionFromQuery(
            withoutPresets(t.live, isUnsavedPreset, t.saved),
            selectEffectivePresets(s),
          ),
        },
        tracks.map((track, i) => ({ track, position: positions[i] })),
        { beside: tabId },
      ).then((source) => {
        // A track playing from the query goes on playing from the playlist:
        // "Locate" finds it there, and what plays next follows the playlist.
        // Re-read after the await: it may have moved on to another track.
        const ct = get().currentTrack;
        if (!source || ct?.sourceTabId !== tabId) return;
        // Its own row's entry, while the rows on screen are the ones
        // converted. Otherwise, the track's first entry, if it has one.
        const own =
          ct.rowIndex !== null && get().pages[tabId]?.result === result
            ? entryAt[ct.rowIndex]
            : undefined;
        const entry =
          own !== undefined && tracks[own] === ct.id
            ? own
            : tracks.indexOf(ct.id);
        if (entry !== -1) handOverPlayback(source.id, entry);
      });
    },
    newQueryTab: () => openNewQuery(null),
    openTableRecords: (table) => {
      // The table's defaults come from the presets: opened from none, the tab
      // would show every raw column, and nothing fills them in later.
      if (!selectPresetsReady(get())) return;
      const { presets, tabs, activeTabId } = get();
      const def = definitionForBase(table, presets);
      def.filter = { custom: "", presets: [] };
      const beside = tabs.findIndex((t) => t.id === activeTabId);
      openUnsavedTab(def, {
        index: beside === -1 ? undefined : beside + 1,
        name: relatedRecordsTabName(table, undefined),
      });
    },
    openRecordsTab: (besideTabId, query, name) => {
      openRecords(besideTabId, query, name);
    },
    showChildRecords: (tabId, parentTable, parents, childTable) => {
      const { tables } = get().schema;
      const field = buildFormFields(tables, parentTable).find(
        (f) => f.kind === "multiRecord" && f.table === childTable,
      );
      if (field?.kind !== "multiRecord") return;
      // What the children point back at is the parent's `id`, whatever its key.
      const ids = new Set<string>();
      for (const parent of parents) {
        const id = parent.key.find((k) => k.column === "id")?.value;
        if (id) ids.add(id);
      }
      if (ids.size === 0) return;
      const newId = openRecords(
        tabId,
        childRecordsTabQuery(
          field,
          [...ids],
          embedSpec(tables, field.table, field.column),
        ),
        relatedRecordsTabName(childTable, undefined),
      );
      nameTabForRecord(newId, parentTable, parents, childTable);
    },

    showArtistRecords: (tabId, artists, table) => {
      const ids = new Set<string>();
      for (const artist of artists) {
        const id = artist.key.find((k) => k.column === "id")?.value;
        if (id) ids.add(id);
      }
      if (ids.size === 0) return;
      const def = definitionForBase(table, get().presets);
      def.filter = {
        custom: (table === "track" ? artistTracksFilter : artistAlbumsFilter)([
          ...ids,
        ]),
        presets: [],
      };
      const beside = get().tabs.findIndex((t) => t.id === tabId);
      const newId = openUnsavedTab(def, {
        index: beside === -1 ? undefined : beside + 1,
        name: relatedRecordsTabName(table, undefined),
      });
      nameTabForRecord(newId, "artist", artists, table);
    },

    navigateRecords: (tabId, id, records) => {
      switch (id) {
        case "album_tracks":
          actions.showChildRecords(tabId, "album", records, "track");
          break;
        case "artist_tracks":
          actions.showArtistRecords(tabId, records, "track");
          break;
        case "artist_albums":
          actions.showArtistRecords(tabId, records, "album");
          break;
      }
    },

    // A settings tab's handle text is fixed, so the rename affordances stand
    // down for it. A query or playlist tab can be renamed, saved or not: an
    // unsaved query keeps the name on its tab alone, and takes it along when
    // it's saved.
    beginRename: (id, where = "tab") => {
      const t = selectPageTab(get(), id);
      if (t) {
        set((s) => {
          s.renaming = { id, buffer: t.name, where };
        });
      }
    },
    setRenameBuffer: (text) =>
      set((s) => {
        if (s.renaming) s.renaming.buffer = text;
      }),
    commitRename: () => {
      const r = get().renaming;
      if (!r) return;
      const name = r.buffer.trim();
      const t = selectPageTab(get(), r.id);
      set((s) => {
        s.renaming = null;
      });
      if (!t || t.name === name) return;
      const persisted = selectIsPersisted(get(), r.id);
      // A saved source can't go nameless; an unsaved query can (back to "new").
      if (name === "" && persisted) return;
      editPageTab(r.id, (x) => {
        x.name = name;
      });
      if (!persisted) return;
      void sourceRename({ id: r.id, name })
        .then(() => actions.loadSources())
        .catch((err) => console.error("source rename failed", err));
    },
    cancelRename: () =>
      set((s) => {
        s.renaming = null;
      }),

    requestDelete: (id) => {
      // The source may be open in a tab, or only listed in the explorer.
      const t = selectPageTab(get(), id);
      const listed = get().sources.data.find((q) => q.id === id);
      const name = t?.name ?? listed?.name;
      const kind = t?.kind ?? listed?.kind;
      if (name === undefined || kind === undefined) return;
      const unsaved = selectIsUnsaved(get(), id);
      set((s) => {
        s.pendingDelete = { id, kind, name, unsaved };
      });
    },
    confirmDelete: () => {
      const pending = get().pendingDelete;
      if (!pending) return;
      set((s) => {
        s.pendingDelete = null;
      });
      deleteSource(pending.id, pending.kind);
    },
    cancelDelete: () =>
      set((s) => {
        s.pendingDelete = null;
      }),

    toggleBuilderSection: (tabId, section) => {
      set((s) => {
        const open = s.pages[tabId]?.builderSection ?? null;
        pageDraft(s, tabId).builderSection = open === section ? null : section;
      });
    },
    focusBuilderSection: (tabId, section) => {
      // A full-mode query has no sections: the `query.focus_*` commands open the
      // one editor it does have, rather than doing nothing at all.
      if (selectQueryTab(get(), tabId)?.live.full != null) {
        set((s) => {
          pageDraft(s, tabId).fullEditorOpen = true;
          s.builderFocus = { tabId, section, seq: ++builderFocusSeq };
        });
        return;
      }
      set((s) => {
        pageDraft(s, tabId).builderSection = section;
        s.builderFocus = { tabId, section, seq: ++builderFocusSeq };
      });
    },
    clearBuilderFocus: () =>
      set((s) => {
        s.builderFocus = undefined;
      }),
    requestBaseMenu: (tabId) => {
      if (selectQueryTab(get(), tabId) === undefined) return;
      set((s) => {
        s.baseMenuRequest = tabId;
      });
    },
    clearBaseMenuRequest: () =>
      set((s) => {
        s.baseMenuRequest = undefined;
      }),
    toggleFullEditor: (tabId) =>
      set((s) => {
        pageDraft(s, tabId).fullEditorOpen = !s.pages[tabId]?.fullEditorOpen;
      }),
    toggleExpandPreset: (tabId, presetId) => {
      set((s) => {
        const page = pageDraft(s, tabId);
        page.expandedPresets = page.expandedPresets.includes(presetId)
          ? page.expandedPresets.filter((p) => p !== presetId)
          : [...page.expandedPresets, presetId];
      });
    },
    revealDiagnostic: (tabId) => {
      const origin = get().pages[tabId]?.diagnostic?.origin;
      if (!origin) return;
      if (origin.kind === "prelude") {
        actions.openStructureTab("prelude");
      } else if (origin.kind === "tableSetting") {
        actions.openStructureTab({
          table: origin.table,
          setting: origin.setting,
        });
      } else if (origin.kind === "computedColumn") {
        actions.openStructureTab({
          table: origin.table,
          computedColumn: origin.name,
        });
      } else if (origin.kind === "customComparison") {
        actions.openStructureTab({
          table: origin.table,
          comparison: origin.name,
        });
      } else if (origin.kind === "full") {
        // There's only the one editor; any section's focus request opens it.
        actions.focusBuilderSection(tabId, "filter");
      } else {
        actions.focusBuilderSection(tabId, origin.section);
        if (origin.kind === "preset") {
          set((s) => {
            const page = pageDraft(s, tabId);
            if (!page.expandedPresets.includes(origin.id))
              page.expandedPresets.push(origin.id);
          });
        }
      }
    },

    setBase: (tabId, table) => {
      const t = selectQueryTab(get(), tabId);
      if (!t) return;
      const live = t.live;
      // Re-picking the table a sectioned query already sits on is a no-op —
      // otherwise it would silently throw away the sort and display the user
      // built on it. (In full mode there's always something to do: leave it.)
      if (live.full == null && live.base === table) return;
      // The new table's defaults come from the presets: rebased onto none, the
      // query would show every raw column, and nothing fills them in later.
      if (!selectPresetsReady(get())) return;
      const rebased = rebasedDefinition(live, table, get().presets);
      set((s) => {
        pageDraft(s, tabId).fullEditorOpen = false;
      });
      changeLive(tabId, (x) => assignDefinition(x, "live", rebased), "now");
    },
    convertToFull: (tabId) => {
      const t = selectQueryTab(get(), tabId);
      if (!t) return;
      // The presets the query names are inlined into the text, so converting
      // before they've loaded would silently drop their sort, display and
      // filter, and autosave the loss.
      if (t.live.full == null && !selectPresetsReady(get())) return;
      // Show the editor either way — for an already-full query that's all the
      // menu entry can still do.
      set((s) => {
        pageDraft(s, tabId).fullEditorOpen = true;
      });
      if (t.live.full != null) return;
      const full = toFullQuery(t.live, selectEffectivePresets(get()));
      set((s) => {
        pageDraft(s, tabId).builderSection = null;
      });
      editQueryLive(tabId, (def) => {
        def.full = full;
      });
    },
    setFullText: (tabId, text) =>
      editQueryLive(
        tabId,
        (def) => {
          def.full = text;
        },
        "debounced",
      ),
    setFilterCustom: (tabId, text) =>
      editLive(
        tabId,
        (def) => {
          def.filter.custom = text;
        },
        "debounced",
      ),
    clearFilterCustom: (tabId) =>
      editLive(tabId, (def) => {
        def.filter.custom = "";
      }),
    setFilterStrategy: (tabId, strategy) =>
      editLive(tabId, (def) => {
        const from = filterStrategyOf(def.filter);
        if (from === strategy) return;
        def.filter.custom = convertFilterText(
          def.filter.custom,
          from,
          strategy,
        );
        if (strategy === "basic_text") def.filter.strategy = strategy;
        else delete def.filter.strategy;
      }),
    toggleFilterPreset: (tabId, presetId) => {
      if (selectPageTab(get(), tabId)?.live.filter.presets.includes(presetId)) {
        removePresetFromPage(tabId, "filter", presetId);
        return;
      }
      editLive(tabId, (def) => {
        def.filter.presets.push(presetId);
      });
    },
    setSectionContent: (tabId, section, content) => {
      const before = selectPageTab(get(), tabId)?.live[section];
      editLive(tabId, (def) => {
        def[section] = content;
      });
      if (
        before &&
        "preset" in before &&
        !("preset" in content && content.preset === before.preset)
      ) {
        forgetPageUse(tabId, before.preset);
      }
    },
    setSectionCustomText: (tabId, section, text) =>
      editLive(
        tabId,
        (def) => {
          def[section] = { custom: text };
        },
        "debounced",
      ),
    reshuffle: (tabId, section) =>
      editLive(tabId, (def) => {
        def[section] = shuffleContent();
      }),
    revertLive: (tabId) => {
      const t = selectQueryTab(get(), tabId);
      if (!t) return;
      replaceLive(tabId, cloneDefinition(t.saved));
    },

    undo: (tabId) => {
      if (selectIsWriting(get(), tabId)) return;
      // An edit still waiting on its debounced run is undone first: record it,
      // so it's there to redo.
      checkpoint(tabId);
      const from = get().pages[tabId]?.undo;
      const step = from && stepToUndo(from);
      if (from && step)
        traverseStep(tabId, from, step, stepBack(from), "revert");
    },
    redo: (tabId) => {
      if (selectIsWriting(get(), tabId) || !selectCanRedo(get(), tabId)) return;
      const from = get().pages[tabId]?.undo;
      const step = from && stepToRedo(from);
      if (from && step) {
        traverseStep(tabId, from, step, stepForward(from), "apply");
      }
    },
    writeStep,
    removeRows: (tabId, rows) => {
      const s = get();
      const t = selectPageTab(s, tabId);
      const result = s.pages[tabId]?.result;
      if (t?.kind !== "playlist" || !result) return;
      const removed = new Set(rows);
      const ids = new Set<string>();
      for (const row of removed) {
        const entry = rowEntry(result, row);
        if (entry) ids.add(entry.id);
      }
      if (ids.size === 0) return;
      // What's selected once they're gone: the row after the last of them, or
      // when there's none, the last row before it that stays.
      const last = Math.max(...removed);
      const staying = (row: number) =>
        removed.has(row) ? undefined : rowEntry(result, row)?.id;
      let next: string | undefined;
      for (let row = last + 1; row < result.rowCount && !next; row++) {
        next = staying(row);
      }
      for (let row = last - 1; row >= 0 && !next; row--) next = staying(row);
      const { playlistId } = t;
      void writeStep(tabId, async () => {
        // Read inside the queue: a removal queued before this one may already
        // have taken some of these entries.
        const doomed = (await fetchPlaylistEntries(playlistId)).filter((e) =>
          ids.has(e.id),
        );
        if (doomed.length === 0) return undefined;
        return {
          writes: removeEntriesWrites(playlistId, doomed),
          // The reload keeps the user's place, and selects that row wherever
          // it is now, as the reload after a rearrangement does. With nothing
          // left to select, it's an ordinary reload.
          landed: () => {
            if (next !== undefined) rearranged.set(tabId, new Set([next]));
          },
        };
      });
    },
    removeMatching: (tabId) => pruneByFilter(tabId, false),
    removeDuplicateEntries: (tabId) => {
      const t = selectPageTab(get(), tabId);
      if (t?.kind !== "playlist") return;
      const { playlistId } = t;
      let found: number | undefined;
      void writeStep(tabId, async () => {
        // Read inside the queue, so entries added or removed ahead of this
        // are counted.
        const doomed = duplicateEntries(await fetchPlaylistEntries(playlistId));
        found = doomed.length;
        if (found === 0) return undefined;
        return { writes: removeEntriesWrites(playlistId, doomed) };
      }).then((wrote) => {
        // Said either way: the rows may have shown no duplicates to begin
        // with, and nothing on screen changes then.
        if (found === 0) showToast("No duplicate tracks");
        else if (wrote && found !== undefined) {
          showToast(`Removed ${found} duplicate ${nounFor("track", found)}`);
        }
      });
    },
    keepMatching: (tabId) => pruneByFilter(tabId, true),
    commitSort: (tabId) => {
      const s = get();
      const t = selectPageTab(s, tabId);
      if (t?.kind !== "playlist") return;
      if (!selectCanWriteFromRows(s, tabId) || !selectSortApplied(s, tabId))
        return;
      // The sort the user is looking at, which is what they asked to keep.
      const { playlistId, live } = t;
      void writeStep(tabId, async () => ({
        writes: setPositionsWrites(
          renumberMoves(await sortedEntries(playlistId, live)),
        ),
        edit: (def) => {
          def.sort = playlistOrderContent();
        },
      }));
    },
    requestAddToPlaylist: (tabId, rows) => {
      const s = get();
      // In the order shown, whatever order the rows were selected in.
      const trackIds: string[] = [];
      for (const row of [...rows].sort((a, b) => a - b)) {
        const id = selectTrackIdAt(s, tabId, row);
        if (id !== undefined) trackIds.push(id);
      }
      actions.requestAddTracksToPlaylist(tabId, trackIds);
    },
    requestAddTracksToPlaylist: (tabId, trackIds) => {
      if (trackIds.length === 0) return;
      set((d) => {
        d.pendingAddToPlaylist = { fromTabId: tabId, trackIds: [...trackIds] };
      });
    },
    confirmAddToPlaylist: (sourceId) => {
      const pending = get().pendingAddToPlaylist;
      if (!pending) return;
      set((s) => {
        s.pendingAddToPlaylist = null;
      });
      void actions.addTracksToPlaylist(sourceId, pending.trackIds);
    },
    confirmAddToNewPlaylist: (name) => {
      const pending = get().pendingAddToPlaylist;
      const trimmed = name.trim();
      if (!pending || trimmed === "") return;
      set((s) => {
        s.pendingAddToPlaylist = null;
      });
      const positions = sequentialPositions(pending.trackIds.length);
      // Not opened, as adding to an existing playlist opens nothing: the
      // explorer lists it, and the toast says where the tracks went.
      void createPlaylist(
        {
          name: trimmed,
          folder: null,
          definition: newPlaylistDefinition(get().presets),
        },
        pending.trackIds.map((track, i) => ({ track, position: positions[i] })),
        false,
      ).then((source) => {
        if (!source) return;
        const n = pending.trackIds.length;
        showToast(`Added ${n} ${nounFor("track", n)} to “${source.name}”`);
      });
    },
    cancelAddToPlaylist: () =>
      set((s) => {
        s.pendingAddToPlaylist = null;
      }),
    requestRecordDelete: (tabId, table, records) => {
      const s = get();
      if (s.schema.json === undefined || s.recordDelete) return;
      // A row can carry one record twice (a query joining a table to itself),
      // and a record with no key names nothing to delete.
      const keys = new Map(
        records
          .filter((record) => record.key.length > 0)
          .map((record) => [JSON.stringify(record.key), record.key]),
      );
      if (keys.size === 0) return;
      deletion = {
        table,
        keys: [...keys.values()],
        planner: deletePlanner(),
        plan: undefined,
        folders: [],
        ignoreInfo: new Map(),
      };
      set((d) => {
        d.recordDelete = {
          tabId,
          table,
          count: keys.size,
          choices: storedDeleteChoices(env),
          deleteAudioFiles: storedDeleteAudioFiles(env),
          deleteFolders: storedDeleteFolders(env),
          leftoverFolders: [],
          canIgnore: canIgnore(s.schema.allTables),
          ignore: false,
          ignoreReason: "",
          summary: null,
          status: "planning",
          error: null,
        };
      });
      planDeletion();
    },
    setRecordDeleteChoice: (kind, relationshipId, checked) => {
      const pending = get().recordDelete;
      if (!pending || pending.status === "deleting") return;
      const choices = {
        ...pending.choices,
        [kind]: { ...pending.choices[kind], [relationshipId]: checked },
      };
      set((s) => {
        if (s.recordDelete) s.recordDelete.choices = choices;
      });
      persistDeleteChoices(env, choices);
      planDeletion();
    },
    setRecordDeleteIgnore: (checked) => {
      const pending = get().recordDelete;
      if (!pending?.canIgnore || pending.status === "deleting") return;
      if (pending.ignore === checked) return;
      set((s) => {
        if (s.recordDelete) s.recordDelete.ignore = checked;
      });
      planDeletion();
    },
    setRecordDeleteIgnoreReason: (reason) => {
      set((s) => {
        if (s.recordDelete && s.recordDelete.status !== "deleting") {
          s.recordDelete.ignoreReason = reason;
        }
      });
    },
    setRecordDeleteAudioFiles: (checked) => {
      const pending = get().recordDelete;
      if (!pending || pending.status === "deleting") return;
      set((s) => {
        if (s.recordDelete) s.recordDelete.deleteAudioFiles = checked;
      });
      persistDeleteAudioFiles(env, checked);
    },
    setRecordDeleteFolders: (checked) => {
      const pending = get().recordDelete;
      if (!pending || pending.status === "deleting") return;
      set((s) => {
        if (s.recordDelete) s.recordDelete.deleteFolders = checked;
      });
      persistDeleteFolders(env, checked);
    },
    confirmRecordDelete: () => {
      const pending = get().recordDelete;
      const session = deletion;
      const plan = session?.plan;
      if (!pending || !session || !plan || pending.status !== "ready") return;
      if (plan.summary.blocked.length > 0) return;
      const close = () => {
        if (deletion !== session) return;
        deletion = undefined;
        set((s) => {
          s.recordDelete = null;
        });
      };
      const ignored = session.ignoring
        ? ignoreOperations(
            session.ignoring.albums,
            session.ignoring.info,
            pending.ignoreReason,
            nowUtcText(),
          )
        : [];
      const operations = [...plan.operations, ...ignored];
      if (operations.length === 0) {
        // The records were already gone.
        close();
        return;
      }
      set((s) => {
        if (!s.recordDelete) return;
        s.recordDelete.status = "deleting";
        s.recordDelete.error = null;
      });
      // The server removes the audio of the `file` records the request
      // deletes, inside its transaction: if one can't be removed, nothing is
      // deleted.
      const deleteAudioFiles =
        pending.deleteAudioFiles && audioFileCount(plan.summary) > 0;
      // The folders as they were shown, which the server deletes only if
      // they'd still hold no audio.
      const deleteFolders =
        deleteAudioFiles && pending.deleteFolders
          ? session.folders.map((folder) => folder.path)
          : [];
      void dml({
        operations,
        ...(deleteAudioFiles && { deleteAudioFiles }),
        ...(deleteFolders.length > 0 && { deleteFolders }),
      }).then(
        () => {
          close();
          afterRecordDelete(
            pending.tabId,
            plan,
            ignored.filter((op) => op.table === "ignored_album").length,
          );
        },
        (err: unknown) => {
          if (deletion !== session) return;
          // The usual cause is that the records changed after the plan was
          // made, so what was loaded for it is stale: start again from
          // nothing, and leave the reason on show beside the new plan.
          session.planner = deletePlanner();
          session.foldersFor = undefined;
          session.ignoreInfo.clear();
          planDeletion(describeError(err));
        },
      );
    },
    cancelRecordDelete: () => {
      if (get().recordDelete?.status === "deleting") return;
      deletion = undefined;
      set((s) => {
        s.recordDelete = null;
      });
    },
    addTracksToPlaylist: async (sourceId, trackIds) => {
      const playlistId = playlistIdOf(sourceId);
      if (playlistId === undefined || trackIds.length === 0) return;
      await entryWrites.run(sourceId, async () => {
        try {
          // Read inside the queue, so that tracks added ahead of these are
          // already stored, and these go after them.
          const max = await fetchMaxPosition(playlistId);
          await sendPlaylistWrites(
            addEntriesWrites(playlistId, trackIds, max, newUuid).apply,
          );
        } catch (err) {
          console.error("playlist add failed", err);
          return;
        }
        // Said where the user is looking: the playlist itself may be out of
        // sight (a closed drawer, a tab not shown), and a drop or a click in
        // the dialog leaves nothing on screen that changed.
        const name =
          selectPageTab(get(), sourceId)?.name ??
          get().sources.data.find((x) => x.id === sourceId)?.name;
        const count = `${trackIds.length} ${nounFor("track", trackIds.length)}`;
        showToast(
          name === undefined
            ? `Added ${count} to the playlist`
            : `Added ${count} to “${name}”`,
        );
        // Re-read after the awaits: the playlist's page may have opened or
        // closed meanwhile. One that hasn't run yet will see the new entries
        // when it does.
        if (!selectPageTab(get(), sourceId) || !autoRun.has(sourceId)) return;
        // The same SQL, but not the same rows (see "The results after a
        // write" in the playlists spec).
        lastRunSql.delete(sourceId);
        runQuery(sourceId);
      });
    },
    beginRowDrag: (tabId, row) => {
      const tracks = get().pages[tabId]?.lineage?.trackIdColumn !== undefined;
      const playlist = selectPageTab(get(), tabId)?.kind === "playlist";
      if (!tracks && !playlist) return false;
      // Holding a row outside the selection takes it alone (or, in
      // multi-select mode, adds it, as a tap there does).
      if (!selectRowSelection(get(), tabId).has(row)) {
        actions.clickRow(tabId, row, { shift: false, ctrl: false });
      }
      const s = get();
      const result = s.pages[tabId]?.result;
      const trackIds: string[] = [];
      const entryIds: string[] = [];
      // In the order shown, whatever order the rows were selected in.
      const rows = [...selectRowSelection(s, tabId)].sort((a, b) => a - b);
      for (const r of rows) {
        const id = selectTrackIdAt(s, tabId, r);
        if (id !== undefined) trackIds.push(id);
        const entry = playlist && result ? rowEntry(result, r) : undefined;
        if (entry) entryIds.push(entry.id);
      }
      if (trackIds.length === 0 && entryIds.length === 0) return false;
      set((d) => {
        d.rowDrag = {
          fromTabId: tabId,
          trackIds,
          entryIds,
          over: null,
          gap: null,
        };
      });
      return true;
    },
    hoverRowDrag: (sourceId, gap = null) => {
      const drag = get().rowDrag;
      if (!drag) return;
      const takes =
        drag.trackIds.length > 0 &&
        sourceId !== null &&
        sourceId !== drag.fromTabId &&
        get().sources.data.some(
          (x) => x.id === sourceId && x.kind === "playlist",
        );
      const over = takes ? sourceId : null;
      const at =
        gap !== null && rearrangementAt(drag.fromTabId, gap) ? gap : null;
      if (over === drag.over && at === drag.gap) return;
      set((d) => {
        if (!d.rowDrag) return;
        d.rowDrag.over = over;
        d.rowDrag.gap = at;
      });
    },
    endRowDrag: (drop) => {
      const drag = get().rowDrag;
      if (!drag) return false;
      set((d) => {
        d.rowDrag = null;
      });
      if (!drop) return false;
      if (drag.gap !== null) {
        return rearrangeRows(drag.fromTabId, drag.entryIds, drag.gap);
      }
      if (drag.over === null) return false;
      void actions.addTracksToPlaylist(drag.over, drag.trackIds);
      return true;
    },

    patchPreset: (id, patch) => {
      const before = selectPreset(get(), id);
      if (!before) return;
      if (isBuiltInPresetId(id)) {
        // Read-only, but for whether it's a default, which is the user's.
        if (patch.isDefault !== undefined)
          setBuiltInDefault(id, patch.isDefault);
        return;
      }
      let displaced: BuiltInPresetDefault[] = [];
      set((s) => {
        const unsaved = s.unsavedPresets.find((p) => p.id === id);
        if (unsaved) {
          Object.assign(unsaved, patch);
          return;
        }
        const preset = s.presets.find((p) => p.id === id);
        if (!preset) return;
        s.presetSaves[id] ??= { saved: castDraft(before), failed: false };
        Object.assign(preset, patch);
        if (patch.isDefault) displaced = displaceDefault(s, preset);
        if (patch.isDefault !== undefined) settleBuiltInPresets(s);
      });
      sendBuiltInDefaults(displaced);
      if (!isUnsavedPreset(id)) deferPresetSave(id);
      if (
        (patch.definition !== undefined &&
          patch.definition !== before.definition) ||
        (patch.filterStrategy !== undefined &&
          patch.filterStrategy !== before.filterStrategy)
      ) {
        for (const tabId of presetUserPages(id)) runAfterTyping(tabId);
      }
    },
    setPresetFilterStrategy: (id, strategy) => {
      const preset = selectPreset(get(), id);
      if (!preset || preset.filterStrategy === strategy) return;
      actions.patchPreset(id, {
        filterStrategy: strategy,
        definition: convertFilterText(
          preset.definition,
          preset.filterStrategy,
          strategy,
        ),
      });
    },
    flushPresetSave: (id) => saves.flush(presetSaveKey(id)),
    savePreset: (id) => {
      const preset = selectPreset(get(), id);
      if (!preset || preset.name.trim() === "") return;
      if (isUnsavedPreset(id)) {
        addUnsavedPreset(preset);
        return;
      }
      // A retry: the changes would go once the app went quiet (or at their next
      // edit), but the user has asked for it now.
      deferPresetSave(id);
      saves.flush(presetSaveKey(id));
    },
    revertPreset: (id) => {
      if (isUnsavedPreset(id)) {
        for (const t of get().tabs) {
          if (t.kind !== "query" && t.kind !== "playlist") continue;
          const section = presetSectionIn(t.live, id);
          if (section !== null) removePresetFromPage(t.id, section, id);
        }
        set((s) => {
          const m = s.structure;
          m.drafts = m.drafts.filter((d) => d !== id);
          delete m.expanded[presetItemId(id)];
          delete m.listedNames[id];
        });
        sweepUnsavedPresets();
        return;
      }
      const save = get().presetSaves[id];
      if (!save) return;
      saves.cancel(presetSaveKey(id));
      set((s) => {
        const idx = s.presets.findIndex((p) => p.id === id);
        if (idx !== -1) s.presets[idx] = castDraft(save.saved);
        delete s.presetSaves[id];
      });
      for (const tabId of presetUserPages(id)) runEdited(tabId);
    },
    addNewPreset: (tabId, section) => {
      const base = selectPageBase(get(), tabId);
      if (base === "") return;
      const preset = blankPreset(base, section);
      const before = selectPageTab(get(), tabId)?.live[section];
      set((s) => {
        s.unsavedPresets.push(preset);
        const page = pageDraft(s, tabId);
        page.builderSection = section;
        page.expandedPresets.push(preset.id);
      });
      editLive(tabId, (def) => {
        if (section === "filter") def.filter.presets.push(preset.id);
        else def[section] = { preset: preset.id };
      });
      if (before && "preset" in before) forgetPageUse(tabId, before.preset);
    },
    removePreset: removePresetFromPage,
    inlinePreset: (tabId, section, id) => {
      const preset = selectPreset(get(), id);
      if (!preset) return;
      editLive(tabId, (def) => {
        if (section === "filter") {
          const { custom, strategy } = inlinedFilter(def.filter, preset);
          def.filter.presets = def.filter.presets.filter((p) => p !== id);
          def.filter.custom = custom;
          if (strategy === "basic_text") def.filter.strategy = strategy;
          else delete def.filter.strategy;
        } else {
          def[section] = { custom: preset.definition.trim() };
        }
      });
      forgetPageUse(tabId, id);
    },

    openPresetSave: (section, definition, filterStrategy = "querydown") =>
      set((s) => {
        s.presetSave = {
          section,
          definition,
          filterStrategy: section === "filter" ? filterStrategy : "querydown",
          name: "",
          isDefault: false,
        };
      }),
    cancelPresetSave: () =>
      set((s) => {
        s.presetSave = null;
      }),
    patchPresetSave: (patch) =>
      set((s) => {
        if (s.presetSave) Object.assign(s.presetSave, patch);
      }),
    confirmPresetSave: (tabId) => {
      const save = get().presetSave;
      if (!save || !selectPageTab(get(), tabId)) return;
      const name = save.name.trim();
      const base = selectPageBase(get(), tabId);
      if (name === "" || base === "") return;
      const now = nowEpoch();
      const preset: Preset = {
        id: newUuid(),
        name,
        baseTable: base,
        section: save.section,
        definition: save.definition,
        filterStrategy: save.filterStrategy,
        isDefault: save.isDefault,
        createdAt: now,
        modifiedAt: now,
      };
      let displaced: BuiltInPresetDefault[] = [];
      set((s) => {
        s.presets.push(preset);
        if (preset.isDefault) displaced = displaceDefault(s, preset);
        settleBuiltInPresets(s);
      });
      sendBuiltInDefaults(displaced);
      void presetAdd(preset).catch((err) =>
        console.error("preset add failed", err),
      );
      // Point the working definition at the new preset (mirrors `create_preset`).
      editLive(tabId, (def) => {
        if (save.section === "filter") {
          def.filter.custom = "";
          def.filter.presets.push(preset.id);
        } else {
          def[save.section] = { preset: preset.id };
        }
      });
      set((s) => {
        s.presetSave = null;
      });
    },
    openStructureTab: (reveal) => {
      set((s) => {
        // A singleton, like the shortcuts editor.
        if (!s.tabs.some((t) => t.kind === "structure")) {
          s.tabs.push({
            kind: "structure",
            id: STRUCTURE_TAB_ID,
            name: STRUCTURE_TAB_NAME,
          });
        }
        s.activeTabId = STRUCTURE_TAB_ID;
        if (reveal === undefined) return;
        let path: string[];
        if (reveal === "prelude") {
          path = [PRELUDE_ITEM];
        } else if ("setting" in reveal) {
          path = tableSettingPath(reveal.table, reveal.setting);
        } else if ("computedColumn" in reveal) {
          path = computedColumnPath(reveal.table, reveal.computedColumn);
          // Hidden, its row wouldn't be there to open.
          const hidden = isFieldHidden(
            selectTableMetadata(get(), reveal.table),
            { computedColumn: reveal.computedColumn },
          );
          if (hidden) s.showHiddenFields = true;
        } else if ("comparison" in reveal) {
          path = comparisonPath(reveal.table, reveal.comparison);
        } else {
          path = presetSectionPath(reveal.table, reveal.section);
        }
        const m = s.structure;
        for (const item of path) m.expanded[item] = true;
        m.reveal = path[path.length - 1];
      });
    },
    revealStructureItem: (id) =>
      set((s) => {
        s.structure.expanded[id] = true;
        s.structure.reveal = id;
      }),
    clearStructureReveal: () =>
      set((s) => {
        s.structure.reveal = null;
      }),
    setStructureExpanded: (ids, open) =>
      set((s) => {
        const m = s.structure;
        for (const id of ids) {
          if (open) m.expanded[id] = true;
          else delete m.expanded[id];
        }
      }),
    ensureTableSummaries: () => {
      if (get().tableSummaries.status === "idle") {
        void actions.loadTableSummaries();
      }
    },
    loadTableSummaries: async () => {
      const token = ++summariesToken;
      set((s) => {
        s.tableSummaries.status = "loading";
      });
      try {
        const data = await tableSummarize();
        if (token !== summariesToken) return;
        set((s) => {
          s.tableSummaries = { status: "ready", data: castDraft(data ?? []) };
        });
      } catch (err) {
        // The error bar reports it. What was read before stays on show: a
        // table's size a moment out of date still says more than none.
        console.error("table summarize failed", err);
        if (token !== summariesToken) return;
        set((s) => {
          s.tableSummaries.status = "error";
        });
      }
    },
    refreshStructure: () => {
      void actions.loadSchema();
      void actions.loadTableSettings();
      void actions.loadTableSummaries();
    },
    openSchemaDialog: (dialog) =>
      set((s) => {
        s.schemaDialog = castDraft(dialog);
      }),
    closeSchemaDialog: () =>
      set((s) => {
        s.schemaDialog = null;
      }),
    runDdl: async (operations) => {
      if (operations.length === 0) return null;
      saves.flushAll();
      try {
        await ddl({ operations: [...operations] });
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
      set((s) => {
        for (const operation of operations)
          applyStructureOperation(s, operation);
      });
      await reloadAfterDdl(operations, []);
      rerunOpenPages();
      return null;
    },
    requestStructureChange: (change, operations) => {
      const s0 = get();
      if (s0.structureChange || s0.schema.json === undefined) {
        return Promise.resolve(false);
      }
      return new Promise<boolean>((settle) => {
        const session: StructureSession = {
          analyzer: null,
          world: structureWorld(),
          cache: createPlanCache(),
          warmUp: new AbortController(),
          settle,
        };
        structureSession = session;
        set((d) => {
          d.structureChange = {
            change,
            operations: [...operations],
            progress: null,
            chosen: [],
            plan: null,
            status: "checking",
            error: null,
          };
        });
        void (async () => {
          try {
            // The check reads what's stored, and the request names records
            // as they're stored: every write waiting goes out, and is
            // answered, first.
            await saves.drain();
            await querydownReady();
          } catch (err) {
            if (structureSession !== session) return;
            failStructureCheck(err);
            return;
          }
          // The review paints, saying it's checking, before the check begins.
          await nextFrame();
          if (structureSession !== session) return;
          // What's stored as it is now, which a live update may have changed
          // since the request.
          session.world = structureWorld();
          session.analyzer = analyzerFor(session.world.schemaJson);
          if (session.analyzer) {
            // The slow part of the check, a few pieces at a time, so the page
            // stays responsive: what the plan needs of the analyzer.
            try {
              await warmPlanCache(
                session.analyzer,
                session.world,
                session.cache,
                {
                  change,
                  signal: session.warmUp.signal,
                  onProgress: (done, total) => {
                    if (structureSession !== session) return;
                    set((s) => {
                      if (s.structureChange) {
                        s.structureChange.progress = { done, total };
                      }
                    });
                  },
                },
              );
            } catch (err) {
              if (structureSession !== session) return;
              failStructureCheck(err);
              return;
            }
            if (structureSession !== session) return;
          }
          const plan = planStructure();
          // A rename that reaches nothing has nothing to review.
          if (plan && change.kind === "rename" && nothingAffected(plan)) {
            void actions.confirmStructureChange();
          }
        })();
      });
    },
    setStructureChangeChoice: (id, on) => {
      const pending = get().structureChange;
      if (!pending || pending.status !== "ready" || !structureSession) return;
      if (pending.chosen.includes(id) === on) return;
      const chosen = on
        ? [...pending.chosen, id]
        : pending.chosen.filter((x) => x !== id);
      set((s) => {
        if (s.structureChange) s.structureChange.chosen = chosen;
      });
      planStructure();
    },
    confirmStructureChange: async () => {
      const pending = get().structureChange;
      const session = structureSession;
      if (!pending || !session || pending.status !== "ready") return;
      const { plan } = pending;
      const operations: DdlOperation[] = [
        ...(plan?.effects.operations ?? []),
        ...pending.operations,
      ];
      const rewrites = plan?.effects.rewrites ?? [];
      set((s) => {
        if (!s.structureChange) return;
        s.structureChange.status = "applying";
        s.structureChange.error = null;
      });
      try {
        // Nothing written meanwhile may land after the rewrites, over them.
        await saves.drain();
        await ddl({
          operations,
          ...(rewrites.length > 0 && { rewrites: [...rewrites] }),
        });
      } catch (err) {
        if (structureSession !== session) return;
        set((s) => {
          if (!s.structureChange) return;
          s.structureChange.status = "ready";
          s.structureChange.error = describeError(err);
        });
        return;
      }
      structureSession = undefined;
      set((s) => {
        for (const operation of operations)
          applyStructureOperation(s, operation);
        s.structureChange = null;
      });
      for (const operation of operations) cancelSavesOf(operation);
      if (plan) applyPlanToPages(plan);
      session.settle(true);
      await reloadAfterDdl(operations, rewrites);
      // Open pages show their new definitions, but their rows stay as they
      // were: one whose SQL has changed says so, as after another device's
      // change.
      await checkChangedElsewhere();
    },
    cancelStructureChange: () => {
      const pending = get().structureChange;
      if (!pending || pending.status === "applying") return;
      const session = structureSession;
      structureSession = undefined;
      session?.warmUp.abort();
      set((s) => {
        s.structureChange = null;
      });
      session?.settle(false);
    },
    toggleManagedPreset: (id) =>
      set((s) => {
        const m = s.structure;
        const item = presetItemId(id);
        if (m.expanded[item]) {
          delete m.expanded[item];
          delete m.listedNames[id];
        } else {
          m.expanded[item] = true;
          const preset = [...s.presets, ...s.unsavedPresets].find(
            (p) => p.id === id,
          );
          if (preset) m.listedNames[id] = preset.name;
        }
      }),
    openPresetDraft: (baseTable, section) =>
      addManagerDraft(blankPreset(baseTable, section)),
    duplicatePreset: (id) => {
      const preset = selectPreset(get(), id);
      if (!preset) return;
      addManagerDraft({
        ...blankPreset(preset.baseTable, asSection(preset.section)),
        name: `${preset.name} copy`,
        definition: preset.definition,
        filterStrategy: preset.filterStrategy,
        // Two defaults would displace one another (sort, display) or double up
        // (filter) — a copy starts out as an ordinary preset.
      });
    },
    editPresetCopy: (id, tabId) => {
      const preset = selectPreset(get(), id);
      if (!preset || !isBuiltInPresetId(id)) return;
      const section = asSection(preset.section);
      const copy: Preset = {
        ...blankPreset(preset.baseTable, section),
        name: `${preset.name} copy`,
        definition: preset.definition,
        filterStrategy: preset.filterStrategy,
        // The copy takes over as the default once it's saved, so customizing
        // the default is one gesture.
        isDefault: preset.isDefault,
      };
      if (tabId === undefined) {
        addManagerDraft(copy);
        set((s) => {
          s.presetDefinitionFocus = copy.id;
        });
        return;
      }
      if (!selectPageTab(get(), tabId)) return;
      set((s) => {
        s.unsavedPresets.push(copy);
        s.presetDefinitionFocus = copy.id;
        const page = pageDraft(s, tabId);
        page.builderSection = section;
        page.expandedPresets.push(copy.id);
      });
      editLive(tabId, (def) => {
        if (section === "filter") {
          const at = def.filter.presets.indexOf(id);
          if (at === -1) def.filter.presets.push(copy.id);
          else def.filter.presets[at] = copy.id;
        } else {
          def[section] = { preset: copy.id };
        }
      });
      forgetPageUse(tabId, id);
    },
    clearPresetDefinitionFocus: () =>
      set((s) => {
        s.presetDefinitionFocus = null;
      }),
    requestPresetDelete: (id) => {
      if (isBuiltInPresetId(id)) return;
      if (isUnsavedPreset(id)) {
        actions.revertPreset(id);
        return;
      }
      set((s) => {
        if (s.presets.some((p) => p.id === id)) s.pendingPresetDelete = id;
      });
    },
    cancelPresetDelete: () =>
      set((s) => {
        s.pendingPresetDelete = null;
      }),
    confirmPresetDelete: () => {
      const id = get().pendingPresetDelete;
      if (id === null) return;
      set((s) => {
        s.pendingPresetDelete = null;
        s.presets = s.presets.filter((p) => p.id !== id);
        settleBuiltInPresets(s);
        delete s.presetSaves[id];
        const m = s.structure;
        delete m.expanded[presetItemId(id)];
        delete m.listedNames[id];
        for (const page of Object.values(s.pages)) {
          page.expandedPresets = page.expandedPresets.filter((p) => p !== id);
        }
      });
      // Its waiting changes would only be written to a preset that's gone.
      saves.cancel(presetSaveKey(id));
      void presetDelete({ id }).catch((err) =>
        console.error("preset delete failed", err),
      );
    },
    openViewSql: (tabId) => {
      const t = selectPageTab(get(), tabId);
      const schemaJson = get().schema.json;
      if (!t || schemaJson === undefined) return;
      try {
        const { sql } = compilePage(t, schemaJson);
        set((s) => {
          s.viewSql = sql;
        });
      } catch (err) {
        set((s) => {
          s.viewSql = String(err instanceof Error ? err.message : err);
        });
      }
    },
    closeViewSql: () =>
      set((s) => {
        s.viewSql = null;
      }),
    openExportData: (tabId) => {
      const tab = selectPageTab(get(), tabId);
      if (!tab) return;
      // One selected row is more likely the row the menu happened to be opened
      // beside than a choice of what to export; several are a choice.
      const selected = selectRowSelection(get(), tabId).size;
      // The columns the last export with the same display preset left out.
      const displayPreset = exportColumnsKey(tab.live);
      const result = get().pages[tabId]?.result;
      const excludedColumns =
        displayPreset !== null && result
          ? rememberedExclusions(
              storedExportColumns(env, displayPreset),
              result.visible,
            )
          : [];
      set((s) => {
        s.exportData = {
          tabId,
          displayPreset,
          rows: selected > 1 ? "selected" : "all",
          excludedColumns,
          rawColumns: [],
          error: null,
        };
      });
    },
    setExportRows: (rows) =>
      set((s) => {
        if (s.exportData) {
          s.exportData.rows = rows;
          s.exportData.error = null;
        }
      }),
    setExportAllColumnsIncluded: (included) =>
      set((s) => {
        if (!s.exportData) return;
        const result = s.pages[s.exportData.tabId]?.result;
        s.exportData.excludedColumns =
          included || !result ? [] : result.visible.map((c) => c.index);
        s.exportData.error = null;
      }),
    setExportColumnIncluded: (column, included) =>
      set((s) => {
        if (!s.exportData) return;
        const rest = s.exportData.excludedColumns.filter((c) => c !== column);
        s.exportData.excludedColumns = included ? rest : [...rest, column];
        s.exportData.error = null;
      }),
    setExportColumnRaw: (column, raw) =>
      set((s) => {
        if (!s.exportData) return;
        const rest = s.exportData.rawColumns.filter((c) => c !== column);
        s.exportData.rawColumns = raw ? [...rest, column] : rest;
        s.exportData.error = null;
      }),
    closeExportData: () =>
      set((s) => {
        s.exportData = null;
      }),
    copyExportData: () => {
      const text = selectExportText(get());
      if (text === undefined) return;
      rememberExportColumns();
      finishExport(env.writeClipboardText(text).then(() => true));
    },
    downloadExportData: () => {
      const text = selectExportText(get());
      if (text === undefined) return;
      rememberExportColumns();
      finishExport(
        env.saveTextFile(EXPORT_FILE_NAME, text, "text/csv;charset=utf-8"),
      );
    },
    openAbout: () =>
      set((s) => {
        s.aboutOpen = true;
      }),
    closeAbout: () =>
      set((s) => {
        s.aboutOpen = false;
      }),

    toggleGlobalSearch: () => {
      if (get().globalSearch) {
        actions.closeGlobalSearch();
        return;
      }
      set((s) => {
        s.globalSearch = {
          text: "",
          strategy: "basic_text",
          sections: castDraft(emptySearchSections()),
          highlight: 0,
          revealed: null,
        };
      });
    },
    closeGlobalSearch: () => {
      cancelSearchTimer();
      for (const kind of SEARCH_KINDS) searchRuns[kind]++;
      set((s) => {
        s.globalSearch = null;
      });
    },
    setGlobalSearchText: (text) => {
      const search = get().globalSearch;
      if (!search || search.text === text) return;
      set((s) => {
        if (!s.globalSearch) return;
        s.globalSearch.text = text;
        resetSearchPlace(s.globalSearch);
      });
      cancelSearchTimer();
      // Clearing the box clears the results at once; there's nothing to wait
      // for.
      if (!searchesFor(text)) runGlobalSearch();
      else searchTimer = setTimeout(runGlobalSearch, SEARCH_DEBOUNCE_MS);
    },
    setGlobalSearchScope: (scope) => {
      if (get().globalSearchScope === scope) return;
      set((s) => {
        s.globalSearchScope = scope;
        if (!s.globalSearch) return;
        resetSearchPlace(s.globalSearch);
        // All three kinds can't share a filter written for one table.
        if (!offersQuerydown(scope)) {
          s.globalSearch.text = convertFilterText(
            s.globalSearch.text,
            s.globalSearch.strategy,
            "basic_text",
          );
          s.globalSearch.strategy = "basic_text";
        }
      });
      persistSearchScope(env, scope);
      runGlobalSearch();
    },
    setGlobalSearchStrategy: (strategy) => {
      const search = get().globalSearch;
      if (!search || search.strategy === strategy) return;
      if (strategy === "querydown" && !offersQuerydown(get().globalSearchScope))
        return;
      set((s) => {
        if (!s.globalSearch) return;
        s.globalSearch.text = convertFilterText(
          s.globalSearch.text,
          s.globalSearch.strategy,
          strategy,
        );
        s.globalSearch.strategy = strategy;
        resetSearchPlace(s.globalSearch);
      });
      runGlobalSearch();
    },
    openGlobalSearchInTab: (kind) => {
      const search = get().globalSearch;
      if (!search || !searchesFor(search.text)) return;
      const def = definitionForBase(kind, get().presets);
      def.filter = searchTabFilter(kind, search.text, search.strategy);
      // Beside the tab in front, as a result's own new tab goes.
      const beside = get().tabs.findIndex((t) => t.id === get().activeTabId);
      const name = searchTabName(kind, search.text);
      actions.closeGlobalSearch();
      openUnsavedTab(def, {
        index: beside === -1 ? undefined : beside + 1,
        name,
      });
    },
    setGlobalSearchPage: (kind, page) => {
      const search = get().globalSearch;
      if (!search || search.sections[kind].page === page) return;
      set((s) => {
        if (!s.globalSearch) return;
        s.globalSearch.sections[kind].page = page;
        s.globalSearch.revealed = null;
      });
      void searchKind(kind, false);
    },
    setGlobalSearchHighlight: (index) =>
      set((s) => {
        if (s.globalSearch) s.globalSearch.highlight = index;
      }),
    moveGlobalSearchHighlight: (delta) => {
      const s0 = get();
      if (!s0.globalSearch) return;
      const count = selectGlobalSearchHits(s0).length;
      if (count === 0) return;
      const at = Math.min(s0.globalSearch.highlight, count - 1);
      const next = Math.max(0, Math.min(count - 1, at + delta));
      set((s) => {
        if (!s.globalSearch) return;
        s.globalSearch.highlight = next;
        s.globalSearch.revealed = null;
      });
    },
    revealGlobalSearchHit: (id) =>
      set((s) => {
        if (s.globalSearch) s.globalSearch.revealed = id;
      }),
    chooseGlobalSearchHit: (hit, actionId) => {
      const offered = searchActions(hit.kind);
      const action =
        actionId !== undefined
          ? recordAction(actionId)
          : offered.length === 1
            ? offered[0]
            : undefined;
      if (action === undefined) {
        // Several ways to go: they slide out from under the result first.
        if (offered.length === 0) return;
        const open = get().globalSearch?.revealed === hit.id;
        actions.revealGlobalSearchHit(open ? null : hit.id);
        return;
      }
      // A new tab goes beside the one in front, as any other does.
      const beside = get().activeTabId ?? "";
      actions.closeGlobalSearch();
      action.run(
        {
          tabId: beside,
          place: "search",
          table: hit.kind,
          records: [
            { table: hit.kind, key: [{ column: "id", value: hit.id }] },
          ],
        },
        actions,
      );
    },
    openLogTab: () =>
      set((s) => {
        // A singleton, like the shortcuts editor.
        if (!s.tabs.some((t) => t.kind === "log")) {
          s.tabs.push({ kind: "log", id: LOG_TAB_ID, name: LOG_TAB_NAME });
        }
        s.activeTabId = LOG_TAB_ID;
      }),
    log: addLogEntry,
    startLogging: () => {
      if (get().logging) return;
      set((s) => {
        s.logging = true;
      });
      saveLogging(env.storage, true);
      addLogEntry("app", "Logging started", env.describeEnvironment());
      audio?.logSettings();
    },
    stopLogging: () => {
      if (!get().logging) return;
      addLogEntry("app", "Logging stopped");
      set((s) => {
        s.logging = false;
      });
      saveLogging(env.storage, false);
      saveLog();
    },
    copyLog: () => {
      const entries = get().logEntries;
      const noun = entries.length === 1 ? "entry" : "entries";
      env.writeClipboardText(formatLog(entries, Date.now())).then(
        () => showToast(`Copied the log (${entries.length} ${noun})`),
        (err: unknown) =>
          showToast(`Couldn’t copy the log: ${describeError(err)}`),
      );
    },
    clearLog: () => {
      set((s) => {
        s.logEntries = [];
      });
      logDirty = true;
      saveLog();
      // A log started afresh still says what it's being recorded under.
      if (get().logging) {
        addLogEntry("app", "Log cleared", env.describeEnvironment());
        audio?.logSettings();
      }
    },
    flushLog: saveLog,
    saveSetting: (key, value) => {
      const next = withSetting(get().settingOverrides, key, value);
      set((s) => {
        s.settingOverrides = next;
      });
      const stored = next[key];
      const persisted =
        stored === undefined
          ? settingDelete({ key })
          : settingSet({ key, value: stored });
      void persisted.catch((err) => console.error("setting save failed", err));
      // A setting that feeds the compiler leaves the rows on screen compiled
      // under the old value — so they're now stale. Re-run each open page
      // rather than leave results that no longer answer what they claim.
      if (settingCompiles(key)) rerunOpenPages();
    },
    editPrelude: (text) => {
      const draft = text === selectUserPrelude(get()) ? null : text;
      set((s) => {
        s.preludeDraft = draft;
      });
    },
    savePrelude: () => {
      const draft = get().preludeDraft;
      if (draft === null) return;
      set((s) => {
        s.preludeDraft = null;
      });
      actions.saveSetting("querydown_prelude", draft);
    },
    discardPrelude: () => {
      if (get().preludeDraft === null) return;
      set((s) => {
        s.preludeDraft = null;
      });
    },
    rescanCollection: async () => {
      if (get().rescanning) return;
      set((s) => {
        s.rescanning = true;
      });
      try {
        await collectionRescan();
      } catch (err) {
        console.error("collection rescan failed", err);
      } finally {
        set((s) => {
          s.rescanning = false;
        });
      }
    },

    reportRpcFailure: (method, error) => {
      const message = error instanceof Error ? error.message : String(error);
      addLogEntry("server", `A request to the server failed: ${method}`, [
        message,
      ]);
      if (UNREPORTED_METHODS.has(method)) return;
      set((s) => {
        const current = s.rpcError;
        s.rpcError =
          current?.method === method && current.message === message
            ? { method, message, count: current.count + 1 }
            : { method, message, count: 1 };
      });
    },
    dismissRpcError: () =>
      set((s) => {
        s.rpcError = null;
      }),
    dismissToast: () => {
      clearTimeout(toastTimer);
      set((s) => {
        s.toast = null;
      });
    },
    noteRequest: (settled) => saves.track(settled),
    flushSaves: () => saves.flushAll(),
  };

  // A saved source restored with edits the backend never acknowledged (the
  // page went away before they were written, or the write failed) has them
  // saved now, as if they had just been made.
  for (const t of get().tabs) {
    if (t.kind !== "query" && t.kind !== "playlist") continue;
    if (!pageDefsEqual(t.saved, storedForm(t.id, t.live))) deferSave(t.id);
  }

  // A page that loads with logging on is a page that went away and came back
  // — perhaps without the user seeing it, when the browser discarded a
  // backgrounded tab — which is part of the story the log tells.
  if (get().logging) {
    addLogEntry(
      "app",
      "The app loaded, with logging on",
      env.describeEnvironment(),
    );
  }

  const dispose = () => {
    stopWatchingSystemTheme();
    stopPersistingTabs();
    stopPersistingStructure();
    stopTrackingTabHistory();
    for (const timer of runTimers.values()) clearTimeout(timer);
    runTimers.clear();
    clearTimeout(toastTimer);
    clearTimeout(logSaveTimer);
    saves.dispose();
    onboarding.dispose();
  };

  /** Whether the state write under way is another device's change (see
   * `asRemote`). */
  const isApplyingRemote = () => remoteDepth > 0;

  return { actions, dispose, isApplyingRemote };
}
