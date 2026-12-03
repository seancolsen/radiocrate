import type {
  AppCollection,
  AttachmentRow,
  ComputedColumnRow,
  CoverSource,
  CustomComparisonRow,
  DdlOperation,
  DmlOperation,
  DmlResult,
  LeftoverFolder,
  ScanProgress,
  Preset,
  Source,
  SourceFolder,
  SourceKind,
  TableSummary,
} from "api-client";
import type { AudioQualityPref, LoadedRange } from "../../audio/engine";
import type { TimelineTrack } from "../../audio/timeline";
import type { FilterStrategy } from "../../query/filterStrategy";
import type { TreeItemRef } from "../../query/explorerTree";
import type { LineageMapping } from "../../query/lineage";
import type { QueryDefinition, Section } from "../../query/definition";
import type { QueryDiagnostic } from "../../query/diagnostics";
import type { PageDefinition, PlaylistDefinition } from "../../query/playlist";
import type { Rating } from "../../query/ratings";
import type { QueryResult } from "../../query/result";
import type { ContextualQueryRow } from "../../query/contextualQuery";
import type { OverridesByTable } from "../../query/fieldMetadata";
import type { TableSettingsByTable } from "../../query/tableSettings";
import type { SchemaTable } from "../../query/schema";
import type { TableConstraint } from "../../query/ddl";
import type {
  StructureChange,
  StructurePlan,
} from "../../query/structureChange/types";
import type {
  SearchHit,
  SearchKind,
  SearchScope,
} from "../../query/globalSearch";
import { loadLog, type LogEntry } from "../../log/log";
import type { SettingOverrides } from "../../state/settings";
import { EMPTY_HISTORY, type UndoHistory } from "../../state/undoHistory";
import type { DeleteChoices, DeleteSummary } from "../../record/deletePlan";
import type { FindOptions } from "../../record/findReplace";
import type { AppEnv } from "../env";
import {
  storedAudioQuality,
  storedFindOptions,
  storedSearchScope,
  storedExpandedFolders,
  storedExplorerWidth,
  storedRecordSidebarWidth,
  storedSidebarOpen,
  storedStructureExpanded,
  storedTabs,
  storedTheme,
} from "./persistence";
import type { ThemePref } from "./theme";
import type { RowSelection } from "./rowSelection";

export type { ThemePref };
export type { AudioQualityPref };

/** The fields of a preset its editor edits. */
export type PresetFields = Pick<
  Preset,
  "name" | "definition" | "filterStrategy" | "isDefault"
>;

/** How a saved preset stands against the backend while it has changes the
 * backend hasn't acknowledged, keyed by preset id in `presetSaves`. The changes
 * themselves are already in `presets`: that's the version everything uses, and
 * the write catches up once the app goes quiet (see `api/idleQueue.ts`). */
/** Where an open tab's name is being edited in place: its tab handle, or its
 * row in the explorer's "Opened" list (which, at phone width, covers the tab
 * bar). Only that one shows the field. */
export type RenamePlace = "tab" | "opened";

export interface PresetSaveState {
  /** The preset as the backend has it: what a revert goes back to. */
  saved: Preset;
  /** Whether the last write failed. The error bar has reported it. */
  failed: boolean;
}

/** The "Save as preset" naming-dialog state. */
export interface PresetSave {
  section: Section;
  definition: string;
  /** How `definition` is read: the filter's strategy, for a filter. */
  filterStrategy: FilterStrategy;
  name: string;
  isDefault: boolean;
}

/** The statistics behind the Data structure page — `table.summarize`, which
 * the page asks for as it opens. `"idle"` until it has: nothing else in the
 * app needs them, and they cost a read of every table. */
export interface TableSummariesState {
  status: "idle" | ResourceStatus;
  data: readonly TableSummary[];
}

/** The Data structure page's own state: which items of its tree are open, and
 * the presets being written in it. Kept in the store (not the page) so the
 * actions that create a preset can steer it — a new preset opens expanded — and
 * so anything that sends the user there can open the way to what it's about. */
export interface StructureState {
  /** The tree items showing what's under them, by item id
   * (`query/structure.ts`). Persisted, so the tree comes back as it was left.
   * An id whose item has gone (a dropped table, a deleted preset) just sits
   * here, naming nothing. */
  expanded: Record<string, true>;
  /** The unsaved presets begun here (in `unsavedPresets`), which it lists
   * until they're saved or discarded, or it closes. */
  drafts: string[];
  /** The name each open preset is listed by: the one it opened with (blank for
   * a new one, which puts it at the top of its section). A preset holds its
   * place until it's closed, rather than moving under the caret as it's
   * renamed. */
  listedNames: Record<string, string>;
  /** The item to scroll into view once the page is showing, if any. */
  reveal: string | null;
}

/** Which of a page's result rows "Export results data" writes out. */
export type ExportRows = "all" | "selected";

/** The "Export results data" dialog's state. */
export interface ExportData {
  /** The page whose results it exports. */
  tabId: string;
  /** The saved display preset the page's columns are laid out by, which the
   * columns left out are remembered by (`query/exportColumns.ts`); `null` when
   * its display isn't one, and nothing is remembered. */
  displayPreset: string | null;
  rows: ExportRows;
  /** Visible columns left out, by `ResultColumn.index`. */
  excludedColumns: readonly number[];
  /** Formatted columns written as raw data rather than display text. */
  rawColumns: readonly number[];
  /** Why the last copy or save failed, shown in the dialog (null when it
   * hasn't). */
  error: string | null;
}

/** A fixed sentinel id for the singleton Keyboard Shortcuts tab, so it flows
 * through the same id-keyed tab machinery (select / close / reorder) as
 * queries. Namespaced so it can't collide with a query id. */
export const SHORTCUTS_TAB_ID = "settings:keyboard-shortcuts";

/** The Keyboard Shortcuts tab's handle text — its "name", so every generic tab
 * surface (the tab bar, the explorer's "Opened" list) reads one field. */
export const SHORTCUTS_TAB_NAME = "Keyboard Shortcuts";

/** A fixed sentinel id for the singleton Data structure tab, namespaced like
 * {@link SHORTCUTS_TAB_ID}. */
export const STRUCTURE_TAB_ID = "settings:data-structure";

/** The Data structure tab's handle text. */
export const STRUCTURE_TAB_NAME = "Data structure";

/** A fixed sentinel id for the singleton Logging tab, namespaced like
 * {@link SHORTCUTS_TAB_ID}. */
export const LOG_TAB_ID = "settings:logging";

/** The Logging tab's handle text. */
export const LOG_TAB_NAME = "Logging";

/** An open query tab. Tab id == source id. Carries the working (`live`) query
 * definition the builder edits, and the `saved` one the backend is known to
 * hold.
 *
 * A query is *unsaved* (`persisted: false`) from when it's created — a new
 * query, a Duplicate — until the user saves it: until then it exists only in
 * this tab, it has no name unless it's been given one, and its edits stay here.
 *
 * A saved query saves itself. Every change to its working definition is
 * written to the backend lazily, once the app has gone quiet (see
 * `api/idleQueue.ts`), and `saved` catches up with `live` as each write is
 * acknowledged. Only a write that *fails* surfaces (`saveFailed`): that's what
 * brings back the Save button and the unsaved-changes ✱. */
export interface QueryTab {
  kind: "query";
  id: string;
  /** The query's name. Empty while it's unsaved, unless the user (or the
   * feature that opened it) named it: the tab keeps that name, and the query
   * is saved under it. */
  name: string;
  saved: QueryDefinition;
  live: QueryDefinition;
  persisted: boolean;
  /** Whether the last attempt to save the working definition failed. Cleared
   * by the next one that succeeds. Not restored after a reload: a restored tab
   * whose working definition the backend never acknowledged is just saved
   * again. */
  saveFailed: boolean;
  /** Where an unsaved query goes in the explorer when it's saved: the folder
   * it was created in, or `null` for the top level. Not consulted once it's
   * saved — the explorer tree is where a saved query's place is kept. */
  folder: string | null;
  /** Whether this is a new query the user hasn't touched yet. Its query isn't
   * run until they do — a new query is of every track, which they almost never
   * want to load — so the page offers a "Show all tracks" button where the
   * rows would be. Any edit of the definition (picking another base among
   * them), or any run (Refresh, "Show all tracks"), ends it for good. Absent reads as `false`. Restored after a
   * reload, so a reload doesn't load the rows either. */
  pristine?: boolean;
}

/** An open playlist tab. Tab id == source id; `playlistId` names the
 * `playlist` row the source wraps, which is what the page's query lists the
 * entries of.
 *
 * A playlist is always saved (it exists only as records in the database), so
 * unlike a query tab it has no unsaved state, no folder to be saved into, and
 * always a name. Its working definition saves itself as a saved query's does:
 * lazily, through `source.update_definition`, with `saved` catching up as each
 * write is acknowledged, and `saveFailed` reporting a write that wasn't. */
export interface PlaylistTab {
  kind: "playlist";
  id: string;
  playlistId: string;
  name: string;
  saved: PlaylistDefinition;
  live: PlaylistDefinition;
  /** As {@link QueryTab.saveFailed}. */
  saveFailed: boolean;
}

/** The keyboard-shortcuts editor tab. There is at most one, and its transient UI
 * state (search text, record mode, the capture dialog) lives in the command
 * store — so the tab itself carries no data beyond its identity. */
export interface ShortcutsTab {
  kind: "shortcuts";
  id: typeof SHORTCUTS_TAB_ID;
  name: string;
}

/** The Data structure tab: a tree of every table — its fields and their
 * statistics, its computed columns, and its query presets — and the Querydown
 * prelude. There is at
 * most one; its UI state is the app store's `structure`, and the prelude text
 * being edited in it, until it's saved, is `preludeDraft`. */
export interface StructureTab {
  kind: "structure";
  id: typeof STRUCTURE_TAB_ID;
  name: string;
}

/** The Logging tab, which turns the log on and off and shows it. There is at
 * most one; the log itself is the app store's `logging` and `logEntries`. */
export interface LogTab {
  kind: "log";
  id: typeof LOG_TAB_ID;
  name: string;
}

/** One kind's results in the global search (`query/globalSearch.ts`): the page
 * of them showing, and how many there are in all. While a new search runs, the
 * last one's results stay, until the new ones replace them. */
export interface GlobalSearchSection {
  /** `idle` until something's been searched for. */
  status: "idle" | "loading" | "ready" | "error";
  hits: readonly SearchHit[];
  /** The results there are in all, across every page. */
  total: number;
  /** The page showing, zero based. */
  page: number;
  /** Why the search failed, when it did. */
  error: string | null;
}

/** The global search dialog: what's typed into it and what that found. */
export interface GlobalSearch {
  text: string;
  /** How `text` is read: basic text, or, with one kind showing, Querydown
   * (`offersQuerydown`). Basic text on each open: it isn't remembered. */
  strategy: FilterStrategy;
  sections: Readonly<Record<SearchKind, GlobalSearchSection>>;
  /** The result the arrow keys have reached, and Enter chooses: an index into
   * the results as listed, every kind's in turn. */
  highlight: number;
  /** The result whose actions ("Play" and "Queue" for a track, "Show albums"
   * and "Show tracks" for an artist) are showing, slid out from under it, by
   * its record's id. Only a result with more than one action has them
   * revealed; taking one with a single action runs it. */
  revealed: string | null;
}

/** Every kind's results before anything's been searched for. */
export function emptySearchSections(): Record<SearchKind, GlobalSearchSection> {
  const idle = (): GlobalSearchSection => ({
    status: "idle",
    hits: [],
    total: 0,
    page: 0,
    error: null,
  });
  return { artist: idle(), album: idle(), track: idle() };
}

/** An open tab: a query page, a playlist page, or one of the singleton
 * settings pages (the keyboard-shortcuts editor, the Data structure page, the
 * log). More page kinds (artists, …) slot in here as
 * further variants — the tab bar, the explorer's "Opened" list and the tab
 * commands all work off the shared `kind` / `id` / `name` fields, and only
 * `selectQueryTab` / `selectPageTab` narrow to a page's own state. */
export type Tab = QueryTab | PlaylistTab | ShortcutsTab | StructureTab | LogTab;

/** A tab whose page is the results page — a query's or a playlist's: a working
 * definition built with the filter, sort and display builders, run, and shown
 * as rows. Everything the two share (runs, builders, results, undo, the record
 * editor, autosave) works off this. */
export type PageTab = QueryTab | PlaylistTab;

/** Which kind of page a tab holds — the discriminant every kind-aware surface
 * switches on. */
export type TabKind = Tab["kind"];

/** A track, and the row of a tab's results it was picked from: the playing
 * track, or one waiting in the queue. Results are per tab, and what plays
 * after a track is what its tab lists after its row, so each keeps track of
 * where that row is as the tab's rows change. */
export interface TrackAnchor {
  id: string;
  /** The tab whose results the track was picked from. "Locate" jumps back
   * here; `null` once that tab has been closed. */
  sourceTabId: string | null;
  /** The track's row within that tab's results, when it can be found —
   * re-derived after an auto-advance or a re-run. `null` disables "Locate",
   * and leaves what follows the track as it was last read. */
  rowIndex: number | null;
}

/** How "Find cover art" is going for one album. */
export type CoverSearchStatus =
  | "waiting"
  | "searching"
  /** Found, and now the album's cover. */
  | "found"
  /** Found, and the cover the album already had. */
  | "unchanged"
  | "notFound"
  | "failed";

/** One album the "Find cover art" dialog looks for a cover for. */
export interface CoverSearchAlbum {
  id: string;
  /** Its title, once read: null until then, or when it has none. */
  title: string | null;
  /** The attachment id of the cover it had as the dialog opened, once read:
   * null until then, or when it had none. */
  current: string | null;
  status: CoverSearchStatus;
  /** The cover found, once one is. */
  cover: AttachmentRow | null;
  source: CoverSource | null;
  /** Why the search failed, when it did. */
  error: string | null;
}

/** The "Find cover art" dialog: the albums it's on, the channels the user has
 * checked, and how far it's got. `run` tells one opening from the next, so a
 * search still going when the dialog closed lands nowhere. */
export interface CoverSearch {
  run: number;
  /** The tab the albums were chosen on, whose rows show the covers found. */
  tabId: string;
  /** Every album it was raised on — the ones it searches are
   * {@link coverSearchAlbums}. */
  albums: CoverSearchAlbum[];
  /** Whether the albums' titles and covers have been read, which is what
   * tells the albums that already have one apart. */
  loaded: boolean;
  /** Search for albums that already have a cover too. Unchecked as the
   * dialog opens, which leaves those albums out of it altogether. */
  refetch: boolean;
  /** Look in the albums' folders. */
  folder: boolean;
  /** Look in their tracks' embedded pictures. */
  trackMetadata: boolean;
  phase: "choosing" | "searching" | "done";
}

/** The albums `search` searches: all of them when it re-fetches covers, and
 * otherwise those that had none. None until they're read, when it can't yet
 * tell. */
export function coverSearchAlbums(
  search: CoverSearch,
): readonly CoverSearchAlbum[] {
  if (!search.loaded) return [];
  return search.refetch
    ? search.albums
    : search.albums.filter((album) => album.current === null);
}

/** The track shown in the now-playing bar, and where it came from. */
export interface CurrentTrack extends TrackAnchor {
  /** Filled in asynchronously by the metadata fetch (null until it lands). */
  title: string | null;
  artists: string[];
  /** Its album's cover, an attachment's id, or null when the album has none:
   * filled in by the same fetch. Until that lands it's the cover of the track
   * before, so an album's tracks don't flash the placeholder between them. */
  cover: string | null;
  /** Its album, filled in by the same fetch: `undefined` until that lands,
   * `null` when it's on none. */
  album?: { id: string; title: string | null } | null;
}

/** A track the user queued to play next — after the playing track and the
 * tracks queued before it. */
export type QueuedTrack = TrackAnchor;

/** Live transport state, mirrored out of the audio engine on its events so the
 * bar can render it. The engine remains the source of truth. */
export interface PlaybackState {
  playing: boolean;
  position: number;
  /** Seconds, or `null` before the stream's metadata has loaded. */
  duration: number | null;
  /** Whether anything is queued after the current track ("Next" enabled). */
  hasNext: boolean;
  /** Whether the track is meant to be sounding but is waiting on data — before
   * its first note, or after a seek or a stall. */
  loading: boolean;
  /** The stretches of the track downloaded so far, in seconds. */
  buffered: readonly LoadedRange[];
  /** Why the track couldn't be played, or `null`. */
  error: string | null;
}

/** The transport with nothing loaded: what the bar starts from, and what a
 * seeded bar fills in. */
export const IDLE_PLAYBACK: PlaybackState = {
  playing: false,
  position: 0,
  duration: null,
  hasNext: false,
  loading: false,
  buffered: [],
  error: null,
};

/** The collection's first scan, which the onboarding page starts and follows. */
export interface FirstScan {
  /** Whether the scan has been asked for, and its progress isn't in yet. */
  starting: boolean;
  /** Its progress as the server last reported it, or null before it starts. */
  progress: ScanProgress | null;
  /** Why it couldn't start, failed, or couldn't be followed. */
  error: string | null;
}

/** The timeline manager, open on the audio file the playing track plays from:
 * the tracks on that file, each a stretch of it, as the user is marking them
 * out. While it's open the engine plays the whole file ({@link PlaybackState}
 * is the file's then, not the track's), and the now-playing bar gives way to
 * it. Nothing here is saved until the user saves. */
export interface TimelineState {
  /** The track it was opened from, which stays the playing track whatever
   * part of the file is heard. */
  trackId: string;
  /** Whether the file's tracks have been read yet, or couldn't be. */
  status: "loading" | "ready" | "error";
  /** Why the tracks couldn't be read, or couldn't be saved. */
  error: string | null;
  /** The file, once read. Its `duration` is the library's, in seconds. */
  file: { id: string; path: string; duration: number | null } | null;
  /** The file's tracks as last read from the library. */
  saved: readonly TimelineTrack[];
  /** The same, as edited: what's drawn, and what Save writes. */
  tracks: readonly TimelineTrack[];
  /** The track whose markers are being set. */
  selected: string;
  /** Whether a save is in flight. */
  saving: boolean;
}

/** A request to bring a result row into view (the "Locate" action). Carried as a
 * seq-stamped state slot rather than a one-shot signal: it's an event, and
 * `seq` makes two locates of the *same* row still register as two events; a
 * late mounter can still read the pending value. */
export interface RowReveal {
  tabId: string;
  row: number;
  seq: number;
}

/** Notice that one result row's cells have just been rewritten in place — the
 * re-read that follows a DML write (see `query/rowDml.ts`). Carried the same
 * way as {@link RowReveal}: the results grid consumes it (the result object
 * itself doesn't change, precisely so that the grid *doesn't* treat this as a
 * new result set). */
export interface RowPatch {
  tabId: string;
  row: number;
  seq: number;
}

/** A one-shot request to open a builder section *and* put the caret in its
 * custom input — what the `query.focus_*` commands do. Carried the same way as
 * {@link RowReveal}: the builder that owns the section consumes it. */
export interface BuilderFocus {
  tabId: string;
  section: Section;
  seq: number;
}

/** A one-shot request to put the keyboard focus on the first item of a tab's
 * record editor form — what the `record.focus` command does. The form that is
 * mounted for the tab consumes it (it may not be mounted yet when the command
 * has just opened the editor). */
export interface RecordEditorFocus {
  tabId: string;
  seq: number;
}

/** One record identified by a result row: the table plus a fully-resolved key.
 * What the context menu offers and the record editor opens. The editor opens
 * on one with no key at all, too: a record it's creating (`openNewRecord`). */
export interface RecordRef {
  table: string;
  /** The identifying column/value pairs, in constraint order. Empty for a
   * record that doesn't exist yet (`isNewRecord`). */
  key: readonly { column: string; value: string }[];
}

/** What's open in a tab's record-editor sidebar: the table being edited and the
 * records the current result-row selection identifies for it. A single entry is
 * the ordinary case; more than one is the multi-row "bulk" case, which the form
 * edits as one (see `record/formValues.ts`). The sidebar stays open and resyncs
 * to the selection as it changes (the "Dynamic updates" behavior). */
export interface RecordEditorTarget extends RecordEditorEntry {
  /** What the editor was on before the user opened an embedded record at its
   * top level ("Edit" on the record's menu), oldest first: "Go back" returns to
   * the last of them. The first is what the result-row selection keeps the
   * editor on. Absent (or empty) until the user has done that. */
  back?: readonly RecordEditorEntry[];
}

/** Some records of one table, as the record editor is on them. */
export interface RecordEditorEntry {
  table: string;
  records: readonly RecordRef[];
}

/** The "Delete records" dialog: some records of one table, chosen from a
 * page's rows, and what deleting them takes (`record/deletePlan.ts`).
 *
 * The plan is worked out when the dialog opens, and again each time a choice
 * changes. What it holds here is its outline; the records it loaded along the
 * way, tens of thousands of them for a record much is tied to, stay out of
 * state, with the store's actions. */
export interface RecordDelete {
  /** The page whose rows the records were chosen from, which reloads once
   * they're gone. */
  tabId: string;
  table: string;
  /** How many records were asked for. */
  count: number;
  /** The choices in force: the ones remembered from the last deletions, as
   * changed in this dialog. */
  choices: DeleteChoices;
  /** Whether the audio files of the `file` records the deletion takes are
   * deleted from the collection too. It only counts when it takes some. On
   * unless the user turned it off the last time. */
  deleteAudioFiles: boolean;
  /** Whether the folders the audio files' removal would leave with no audio
   * in them, only other files (cover art, a cue sheet), are deleted whole along
   * with it. Off unless the user turned it on the last time. */
  deleteFolders: boolean;
  /** Those folders, for the plan shown: worked out with it, on the server,
   * which looks at what else is in them. Empty when the plan takes no audio
   * files, or leaves no such folder. */
  leftoverFolders: readonly LeftoverFolder[];
  /** Whether the dialog can offer to ignore the albums the deletion takes: in
   * a library with the tables for it (`record/ignoreAlbum.ts`). It offers to
   * only when the plan takes any. */
  canIgnore: boolean;
  /** Whether the albums the deletion takes, asked for or not, are ignored:
   * recorded with their title, year and main artists, and the user's reason,
   * as they're deleted. Off whenever the dialog opens. */
  ignore: boolean;
  /** Why the user is ignoring them, the same for every album. Blank for no
   * reason. */
  ignoreReason: string;
  /** What the deletion takes under those choices. `null` until the first plan
   * lands; then the last one to land, shown while the next is worked out. */
  summary: DeleteSummary | null;
  /** `"planning"` while a plan is being worked out, `"deleting"` once the
   * deletion has been sent. */
  status: "planning" | "ready" | "deleting";
  /** Why the plan couldn't be worked out, or the deletion made. */
  error: string | null;
}

/** The review of a structure change, while it's up: a table, column,
 * computed column or custom comparison being renamed or removed, checked
 * against every piece of stored Querydown (`query/structureChange/`). What it
 * checked with (the analyzer, the world it planned in) stays with the store's
 * actions; this is what the dialog shows. */
export interface StructureChangeState {
  /** What the user asked to rename or remove. */
  change: StructureChange;
  /** The operations that make the change, sent after the plan's own. */
  operations: DdlOperation[];
  /** How far the check has got, in pieces of stored Querydown, while
   * `status` is `"checking"` and it's under way; `null` before. */
  progress: { done: number; total: number } | null;
  /** The dependents whose remedy the user ticked, by id. */
  chosen: string[];
  /** The plan under those choices: `null` until it's worked out, and when it
   * couldn't be (`error` says why). */
  plan: StructurePlan | null;
  /** `"checking"` while the stored Querydown is checked, `"applying"` once
   * the change has been sent. */
  status: "checking" | "ready" | "applying";
  /** Why the change couldn't be checked, or was refused. */
  error: string | null;
}

/** The status of a boot-time load. `"loading"` covers both "hasn't started" and
 * "in flight" — nothing in this app distinguishes them. */
export type ResourceStatus = "loading" | "ready" | "error";

/** A value loaded once at boot, plus whether that load has landed. `data`
 * carries a sensible empty default so a consumer never has to branch on
 * `undefined` before the load finishes. */
export interface ResourceState<T> {
  status: ResourceStatus;
  data: T;
}

/** The enriched introspection schema: the raw JSON (as fetched, or as a dev/test
 * seam installs it directly — see `setSchemaJson`) and the tables parsed out of
 * it, computed together so no consumer needs its own memo (mapping table:
 * "computed at write time"). `json` is `undefined` until something has been
 * installed, which is what {@link import("./selectors").selectSchemaReady} tests
 * — independently of `status`, so a dev/test override reads as ready even if the
 * real fetch is still in flight or failed. */
export interface SchemaState {
  status: ResourceStatus;
  json: string | undefined;
  /** The current schema's tables: the app's own, whose records a row of
   * results offers to edit, and the ones contextual queries are on. */
  tables: readonly SchemaTable[];
  /** The other schemas' tables, each named by its schema (`/lastfm/scrobble`;
   * see `qualifiedTableName`). */
  otherTables: readonly SchemaTable[];
  /** Both, the current schema's first: every table a query can be based on,
   * the app's definitions are generated for, and the record editor follows
   * links among. */
  allTables: readonly SchemaTable[];
}

/** A dialog about the database's structure, while one is open: which change
 * it's asking about, and of what. A table is named as the app names it
 * (`qualifiedTableName`). Raised from the Data structure page and from the
 * record editor, and drawn once, at the app's root (`SchemaDialogs`). */
export type SchemaDialog =
  | { kind: "createTable"; schema: string }
  | { kind: "renameTable"; table: string }
  | { kind: "addColumn"; table: string }
  | { kind: "editColumn"; table: string; column: string }
  | { kind: "addConstraint"; table: string }
  | { kind: "dropConstraint"; table: string; constraint: TableConstraint };

/** A failed RPC call, as the error bar shows it: which method failed, with what
 * message, and how many times in a row that same failure has happened. */
export interface RpcErrorNotice {
  method: string;
  message: string;
  count: number;
}

/** A brief confirmation that something the user asked for has been done, out
 * of sight of where they asked for it ("Added 3 tracks to “Road Trip”"). It
 * goes by itself after a few seconds. `seq` tells one toast from the next with
 * the same text, so a repeat restarts its time on screen. */
export interface Toast {
  text: string;
  seq: number;
}

/** Everything a page tab's page holds beyond the tab itself: its results and
 * how the user is looking at them. */
export interface QueryPageState {
  /** The decoded, render-ready result (absent until a run lands). */
  result?: QueryResult;
  /** Whether the result now in `result` is a *refresh* of the one before it —
   * a re-run that compiled to the very same SQL (the Refresh button; a revert
   * or preset edit that changed nothing), as against the rows of a query the
   * user has just changed.
   *
   * A refresh leaves the row selection, the record editor standing on it and
   * the results' scroll position alone: same query, same rows, same place in
   * them. Anything else is a new set of rows, and all three are reset. The flag
   * is what tells the grid which of the two swaps it's being handed, so it's
   * read the moment the swap is observed rather than rendered. */
  resultIsRefresh: boolean;
  /** Where the results pane was scrolled to, in logical px — kept so switching
   * tabs and coming back lands where the user left off. A hidden page tears
   * its `CanvasGrid` down (its effects are cleaned up; see `TabContent`), so
   * this is the handoff: the pane writes the live offset here as the tab is
   * hidden, and restores it as it's shown again. It isn't live while the tab
   * is on screen (the grid owns the offset there), and a new result set puts
   * it back to the top. */
  scrollOffset: number;
  /** The result-row selection (absent = none): the selected rows together
   * with the anchor and lead that Shift+click and the arrow keys work from.
   * Written whole, from one of the transitions in `rowSelection.ts`, so
   * subscribers observe a new reference. Cleared when the result changes.
   * Its `rows` `Set` is never mutated or read through a draft, so no
   * `enableMapSet()` plugin is needed. */
  selection?: RowSelection;
  /** Whether the results pane is in multi-select mode: the floating
   * multi-select toolbar is up, and a plain click toggles a row in or out of
   * the selection rather than replacing it (what a touch device has instead of
   * Ctrl+click). Turning it off leaves the selection as it stands; a new result
   * set turns it off along with clearing the selection. */
  multiSelect: boolean;
  /** Whether multi-select mode is in its range mode: a tap selects the rows
   * from the range's origin to the tapped row, instead of toggling that row
   * alone (what a touch device has instead of Shift+click; see
   * `rangedSelection`). Only ever on while `multiSelect` is, and turned off
   * with it. */
  rangeSelect: boolean;
  /** The lineage mapping: which output column (if any) carries `track.id`
   * (drives double-click-to-play) and which tables the rows carry a full
   * primary key for (drives the results context menu's "Edit {table}"
   * entries). A positional mapping into `result`, not a snapshot of row data —
   * absent while the analysis hasn't landed (or found nothing), same as an
   * empty mapping. */
  lineage?: LineageMapping;
  /** The record(s) open in the record-editor sidebar (`null` when it's closed).
   * Per tab — the sidebar belongs to the query page. It's also what keeps the
   * form alive: the forms store holds the form this names for as long as it
   * names it (`FormsActions.retain`). */
  recordEditor: RecordEditorTarget | null;
  /** Whether a run is in flight. */
  running: boolean;
  /** Whether the last run failed (to compile, or to run). The rows on screen,
   * if any, are then an earlier run's, so nothing is built from them that has
   * to match the definition ("Query: Convert to playlist"). */
  runFailed: boolean;
  /** The problem with the page's query that the error strip shows, if any:
   * why it didn't compile, or why the database refused it. Shown at once when
   * a run turns it up; a problem with what's being typed waits for a pause in
   * the typing first, and is cleared the moment the text is fixed (see
   * `nextShown`). While one shows, the rows on screen are an earlier
   * definition's. */
  diagnostic: QueryDiagnostic | null;
  /** The open builder section (null = builder closed). */
  builderSection: Section | null;
  /** Whether the whole-query Querydown editor is open. Kept apart from
   * `builderSection` because it belongs to the other mode: a full-mode query
   * has no sections to open, and a query converted back to sections finds its
   * section state where it left it. */
  fullEditorOpen: boolean;
  /** The presets whose inline editors are open. Only ever what the user opened:
   * nothing but closing it, or taking it out of the query, closes one. */
  expandedPresets: string[];
  /** The page's undo history, checkpointed at every run of its query (see
   * `state/undoHistory.ts`). Replaced wholesale on every change, like
   * `selection`. */
  undo: UndoHistory<PageDefinition>;
  /** Whether the rows on screen no longer answer the page's query as it now
   * compiles, because of a change made on another device: its definition, a
   * preset, the prelude, the schema. Such a change updates the definition and
   * leaves the rows for the user to refresh, and this is what the Refresh
   * button's dot says. The next run that lands clears it. Absent reads as
   * `false`. */
  changedElsewhere?: boolean;
  /** Whether a write to the page's playlist entries is in flight or waiting
   * in the playlist's write queue. Undo and redo wait for it, and so does the
   * history: no checkpoint is recorded while it's set (see `writeStep`). */
  writing: boolean;
}

/** A page with nothing in it yet — what a tab's first page write starts from. */
export function emptyPage(): QueryPageState {
  return {
    resultIsRefresh: false,
    scrollOffset: 0,
    multiSelect: false,
    rangeSelect: false,
    recordEditor: null,
    running: false,
    runFailed: false,
    diagnostic: null,
    builderSection: null,
    fullEditorOpen: false,
    expandedPresets: [],
    undo: EMPTY_HISTORY,
    writing: false,
  };
}

export interface AppState {
  sidebarOpen: boolean; // explorer open/closed (persisted, like theme)
  explorerWidth: number; // explorer width in CSS px (persisted, likewise)
  theme: ThemePref; // light/dark/system (persisted), drives the `data-theme` attribute
  tabs: Tab[]; // open tabs, in tab-bar order
  activeTabId: string | null;
  /** The open tabs' ids, most recently active first — the stack that closing a
   * tab pops (the next one down becomes active) and that the tab switcher
   * cycles through. Kept in step with `tabs` and `activeTabId` by a
   * subscription (`reconcileTabHistory`); not persisted. */
  tabHistory: string[];
  /** The tab switcher overlay, while it's open: the tabs in the order it lists
   * them (a snapshot of `tabHistory`, or of the tab bar's order) and the one
   * highlighted, which becomes active when the switcher is committed. */
  tabSwitcher: { order: string[]; index: number } | null;
  /** The explorer folders showing their contents (persisted). Replaced
   * wholesale on every change, like a page's `selection`. */
  expandedFolders: ReadonlySet<string>;
  /** The explorer item (folder or saved source) whose name is being edited in
   * place, if any. */
  renamingTreeItem: TreeItemRef | null;
  /** A query being added from the explorer ("Add query"), not yet named: the
   * folder it goes at the top of (`null`: the top level), where the explorer
   * shows a name field for it. Nothing exists until it's named. */
  newTreeQuery: { folder: string | null } | null;
  /** Each page tab's page state, keyed by tab id. An entry is created by the
   * first write for its tab and dropped whole when the tab closes. */
  pages: Record<string, QueryPageState>;
  /** Whether the initial `preset.list` load has landed. */
  presetsStatus: ResourceStatus;
  /** Saved query-section presets: the app's built-ins
   * (`query/builtIns/presets.ts`), then the user's, as they have them:
   * `preset.list`, plus every local change from the moment it's made. */
  presets: Preset[];
  /** Saved presets with changes the backend hasn't acknowledged. */
  presetSaves: Record<string, PresetSaveState>;
  /** The user's choices about which built-in presets are defaults
   * (`app.built_in_preset_default`), by id. A built-in with none is a default
   * when its code says so. `presets` holds the built-ins with these applied. */
  builtInPresetDefaults: Record<string, boolean>;
  /** A preset whose editor, once open, takes the caret in its definition
   * rather than its name: a copy just made of a built-in. */
  presetDefinitionFocus: string | null;
  /** Presets the backend has never heard of: being written, in a query that
   * already runs with them or on the Data structure page. A query can use one
   * like any other, but what it stores leaves the reference out until the
   * preset is saved. */
  unsavedPresets: Preset[];
  /** The "Save as preset" dialog, when open. */
  presetSave: PresetSave | null;
  /** The Data structure page's tree state. */
  structure: StructureState;
  /** The dialog about the database's structure, when one is open. */
  schemaDialog: SchemaDialog | null;
  /** Every table's statistics, for the Data structure page. */
  tableSummaries: TableSummariesState;
  /** The preset pending delete confirmation (modal), by id, when open. */
  pendingPresetDelete: string | null;
  /** The compiled SQL shown by the "View SQL" dialog, when open. */
  viewSql: string | null;
  /** The "Export results data" dialog, when open. */
  exportData: ExportData | null;
  /** The in-progress inline rename of an open tab, when active: in its tab
   * handle or its "Opened" row, as `where` says. */
  renaming: { id: string; buffer: string; where: RenamePlace } | null;
  /** The source pending delete confirmation (modal), when open: a query (saved
   * or not) or a playlist. */
  pendingDelete: {
    id: string;
    kind: SourceKind;
    name: string;
    unsaved: boolean;
  } | null;
  /** The "Add to playlist…" dialog, when open: the tracks it adds (in the
   * order their rows were shown), and the tab they were chosen on — which,
   * on a playlist's page, is the playlist the dialog leaves out. */
  pendingAddToPlaylist: {
    fromTabId: string;
    trackIds: readonly string[];
  } | null;
  /** The "Rate" dialog, when open: the tracks it rates, and the tab they were
   * chosen on, whose rows show their new rating as soon as it's written. */
  pendingRate: {
    tabId: string;
    records: readonly RecordRef[];
  } | null;
  /** The "Find cover art" dialog, when open (see {@link CoverSearch}). */
  coverSearch: CoverSearch | null;
  /** Counts the searches that gave albums new covers: each one tells the
   * record editors to read their albums again (`createStores`). */
  coverWrites: number;
  /** The "Delete records" dialog, when open (see {@link RecordDelete}). */
  recordDelete: RecordDelete | null;
  /** The review of a rename or removal of a table, column, computed column or
   * custom comparison, when it's up (see {@link StructureChangeState}). */
  structureChange: StructureChangeState | null;
  /** The result rows being dragged, while a drag is under way (see
   * {@link RowDrag}). */
  rowDrag: RowDrag | null;
  /** Whether the About dialog (versions + the update actions) is open. */
  aboutOpen: boolean;
  /** The global search dialog, while it's open (see {@link GlobalSearch}). */
  globalSearch: GlobalSearch | null;
  /** Which results the global search shows: all three kinds, or one.
   * Remembered across reloads once the user picks one. */
  globalSearchScope: SearchScope;
  /** Whether the app is keeping a log (see `log/log.ts`). Off until the user
   * turns it on, and remembered across reloads. */
  logging: boolean;
  /** The log, oldest entry first. Kept while logging is off, until cleared. */
  logEntries: readonly LogEntry[];
  /** The prelude editor's text while it differs from the prelude in force:
   * edited, and not yet saved (null when there's no such edit). Dropped when
   * the Data structure tab, which holds the editor, closes. */
  preludeDraft: string | null;
  /** The collection the server serves, as `app.collection` answered it at
   * boot: null until it has, or when it couldn't. */
  collection: AppCollection | null;
  /** Whether the app shows itself or the onboarding page, which a collection
   * that has never been scanned gets instead (see `./onboarding.ts`).
   * `"unknown"` until `app.collection` answers, when neither shows. */
  onboarding: "unknown" | "onboarding" | "none";
  /** The onboarding page's scan (see {@link FirstScan}). */
  firstScan: FirstScan;
  /** Whether a `collection.rescan` call is in flight. One at a time, and only
   * from the Settings menu's "Re-scan collection" — which stays open, with the
   * row disabled and spinning, for as long as this is true. */
  rescanning: boolean;
  /** The failed RPC call the error bar shows (null when there's none, or it was
   * dismissed). */
  rpcError: RpcErrorNotice | null;
  /** The confirmation on screen, if any (see {@link Toast}). */
  toast: Toast | null;
  /** The timeline manager, while it's open (see {@link TimelineState}). */
  timeline: TimelineState | null;
  /** The track in the now-playing bar (null when nothing is loaded). */
  currentTrack: CurrentTrack | null;
  /** Transport state for that track. */
  playback: PlaybackState;
  /** The tracks the user queued, in the order they'll play: each one in turn
   * once the playing track is done, and then whatever the last one's tab lists
   * after it. Each track appears at most once. Empty by default, and kept when
   * the bar is closed: it's the user's, and only they (or playing through it)
   * empty it. */
  queuedTracks: readonly QueuedTrack[];
  /** The saved sources — queries and playlists (loads via `source.list`;
   * `refetchSources` reloads). */
  sources: ResourceState<readonly Source[]>;
  /** The explorer's folders (loads via `folder.list`, alongside `sources` —
   * the two lists make up one tree; see `query/explorerTree.ts`). */
  folders: ResourceState<readonly SourceFolder[]>;
  /** The rating vocabulary the results row menu offers (the whole `rating`
   * table, lowest value first). Loaded on demand — the first time a menu that
   * offers it is raised — rather than at boot: it needs the schema the
   * Querydown query compiles against, and a session that never rates anything
   * never asks for it. */
  ratings: ResourceState<readonly Rating[]>;
  /** The enriched introspection schema (loads via one `runSqlScalar`). */
  schema: SchemaState;
  /** The user-customized settings, loaded once via `setting.list`. A missing
   * key reads as that setting's default (see `state/settings.ts`). */
  settingOverrides: SettingOverrides;
  /** What the user has customized about each table's record editor fields
   * (loads via `metadata.field.list`; see `query/fieldMetadata.ts`): their
   * rows alone, each overriding the app's built-ins a column at a time. Read
   * merged with those (`selectEffectiveFieldMetadata`, `selectTableMetadata`),
   * as the form renders, so one change reaches every open form on that table. */
  fieldMetadata: ResourceState<OverridesByTable>;
  /** What the user has customized about each table as a whole — whether it's
   * listed, where, and its Querydown settings (loads via `metadata.table.list`;
   * see `query/tableSettings.ts`): their rows alone, each overriding the
   * app's built-ins (`builtIns/tables.ts`) a column at a time. Read merged with
   * those (`selectEffectiveTableSettings`) wherever tables are listed or the
   * record picker opens. The live versions: an edit shows here at once, and a
   * Querydown setting is written once the app goes quiet. */
  tableSettings: ResourceState<TableSettingsByTable>;
  /** The user's rows of every table's contextual queries
   * (`query/contextualQuery.ts`): their own queries, and their overrides of
   * the app's (`builtIns/contextualQueries.ts`). Read merged with those
   * (`selectEffectiveContextualQueries`, `selectContextualQuery`). The live
   * versions: an edit shows here at once and is written once the app goes
   * quiet, as a query's is. Loaded once, as raw SQL. */
  contextualQueries: ResourceState<readonly ContextualQueryRow[]>;
  /** The user's side of every table's computed columns: the ones they've
   * defined, and their expressions for the app's own (loads via
   * `metadata.computed_column.list`; see `query/computedColumns.ts`). The live
   * versions: an edit shows here at once — in every query compiled from then
   * on — and an expression is written once the app goes quiet. */
  computedColumns: ResourceState<readonly ComputedColumnRow[]>;
  /** The user's side of every table's custom comparisons: the ones they've
   * defined, and their conditions for the app's own (loads via
   * `metadata.custom_comparison.list`; see `query/customComparisons.ts`). The
   * live versions, as `computedColumns` are. */
  customComparisons: ResourceState<readonly CustomComparisonRow[]>;
  /** Whether record editors, and the Data structure page's lists of fields,
   * show the fields the user has hidden. For the whole app rather than for one
   * form, since a form lasts only as long as the selection stays on its
   * records. */
  showHiddenFields: boolean;
  /** Whether the Data structure page lists the tables the user has hidden. */
  showHiddenTables: boolean;
  /** The audio-streaming quality preference (persisted, like theme). */
  audioQuality: AudioQualityPref;
  /** The toggles beside the record editor's Find box — match case, whole
   * word, regular expression — for every form, and persisted. */
  findOptions: FindOptions;
  /** The record-editor sidebar's width in CSS px — app-level (shared by every
   * query page) and persisted, like the explorer's open state. */
  recordSidebarWidth: number;
  /** The pending "this row's cells were rewritten" notice, consumed by the
   * results grid (which repaints). `undefined` when there is none. */
  rowPatch: RowPatch | undefined;
  /** The pending "scroll this row into view" request, consumed by the results
   * grid. `undefined` when there is none. */
  rowReveal: RowReveal | undefined;
  /** The `query.focus_*` commands hand the open builder a "take the caret"
   * request through this slot; the builder clears it once applied. */
  builderFocus: BuilderFocus | undefined;
  /** The `query.change_base` command's request, naming the tab whose wrench
   * menu should open with its Base submenu open; the submenu clears it once
   * it has. */
  baseMenuRequest: string | undefined;
  /** The `record.focus` command's request for the record editor form to take
   * the keyboard; the form clears it once applied. */
  recordEditorFocus: RecordEditorFocus | undefined;
}

/** Result rows picked up to be dragged: the tab they were picked up on, the
 * tracks they hold and (on a playlist's page) the entries they list, each in
 * the order shown, and where they'd go if they were dropped now. Plain data, so
 * the grid that picked the rows up and the explorer they're dropped on can both
 * read it. */
export interface RowDrag {
  fromTabId: string;
  trackIds: readonly string[];
  entryIds: readonly string[];
  /** The source in the explorer that would take the tracks (`null` when none
   * would: the pointer isn't over a playlist, or is over the one they came
   * from). */
  over: string | null;
  /** On a playlist's page, the gap among its rows where the rows would be
   * rearranged to: above row `gap`, or below the last row when `gap` is the
   * row count. `null` when they wouldn't be: the pointer isn't over the rows,
   * the drop would move nothing, or the page can't take a rearrangement now
   * (`selectCanWriteFromRows`). */
  gap: number | null;
}

/** `history` brought in step with the open tabs: the active tab first, then the
 * rest of `history` that is still open, in its order, then any open tab it
 * hadn't heard of (as restored tabs are, on a first load) in tab-bar order.
 * Returns `history` itself when nothing changes. */
export function reconcileTabHistory(
  history: readonly string[],
  tabs: readonly Tab[],
  activeTabId: string | null,
): string[] {
  const open = new Set(tabs.map((t) => t.id));
  const next: string[] = [];
  const seen = new Set<string>();
  const add = (id: string | null) => {
    if (id !== null && open.has(id) && !seen.has(id)) {
      seen.add(id);
      next.push(id);
    }
  };
  add(activeTabId);
  history.forEach(add);
  tabs.forEach((t) => add(t.id));
  return next.length === history.length &&
    next.every((id, i) => id === history[i])
    ? (history as string[])
    : next;
}

/** A shared frozen empty set for tabs with no selection, so a selector returns a
 * stable reference (no per-call allocation, no spurious re-renders). */
export const EMPTY_SELECTION: ReadonlySet<number> = new Set<number>();

/** The open tabs a previous visit left (see `storedTabs`), as tabs: the
 * settings pages (the shortcuts editor, the Data structure page, the log)
 * get their fixed ids and names back, and an active id that names
 * no restored tab falls back to the first one. A restored query or playlist tab
 * has no page yet; its query runs again when it's first viewed. */
function restoredTabs(env: AppEnv): {
  tabs: Tab[];
  activeTabId: string | null;
  unsavedPresets: Preset[];
} {
  const stored = storedTabs(env);
  const tabs = stored.tabs.map((t): Tab => {
    switch (t.kind) {
      case "shortcuts":
        return {
          kind: "shortcuts",
          id: SHORTCUTS_TAB_ID,
          name: SHORTCUTS_TAB_NAME,
        };
      case "structure":
        return {
          kind: "structure",
          id: STRUCTURE_TAB_ID,
          name: STRUCTURE_TAB_NAME,
        };
      case "log":
        return { kind: "log", id: LOG_TAB_ID, name: LOG_TAB_NAME };
      default:
        return { ...t, saveFailed: false };
    }
  });
  // The two pages the Data structure page took over went by ids of their own.
  const storedActive =
    stored.activeTabId !== null &&
    FORMER_STRUCTURE_TAB_IDS.includes(stored.activeTabId)
      ? STRUCTURE_TAB_ID
      : stored.activeTabId;
  const activeTabId = tabs.some((t) => t.id === storedActive)
    ? storedActive
    : (tabs[0]?.id ?? null);
  return { tabs, activeTabId, unsavedPresets: stored.unsavedPresets };
}

/** The ids of the "Query presets" and "Querydown Prelude" tabs, which became the
 * Data structure page: an open-tabs record written before then may name one as
 * the active tab. */
const FORMER_STRUCTURE_TAB_IDS: readonly string[] = [
  "settings:query-presets",
  "settings:querydown-prelude",
];

/** The Data structure page's state as the app starts: its tree open where it
 * was left, and nothing being written in it. */
export function initialStructure(env: AppEnv): StructureState {
  return {
    expanded: Object.fromEntries(
      storedStructureExpanded(env).map((id) => [id, true]),
    ),
    drafts: [],
    listedNames: {},
    reveal: null,
  };
}

export function initialState(env: AppEnv): AppState {
  const { tabs, activeTabId, unsavedPresets } = restoredTabs(env);
  const log = loadLog(env.storage);
  return {
    sidebarOpen: storedSidebarOpen(env),
    explorerWidth: storedExplorerWidth(env),
    theme: storedTheme(env),
    tabs,
    activeTabId,
    tabHistory: reconcileTabHistory([], tabs, activeTabId),
    tabSwitcher: null,
    expandedFolders: storedExpandedFolders(env),
    renamingTreeItem: null,
    newTreeQuery: null,
    pages: {},
    presetsStatus: "loading",
    presets: [],
    presetSaves: {},
    builtInPresetDefaults: {},
    presetDefinitionFocus: null,
    unsavedPresets,
    presetSave: null,
    structure: initialStructure(env),
    schemaDialog: null,
    tableSummaries: { status: "idle", data: [] },
    pendingPresetDelete: null,
    viewSql: null,
    exportData: null,
    renaming: null,
    pendingDelete: null,
    pendingAddToPlaylist: null,
    pendingRate: null,
    coverSearch: null,
    coverWrites: 0,
    recordDelete: null,
    structureChange: null,
    rowDrag: null,
    aboutOpen: false,
    globalSearch: null,
    globalSearchScope: storedSearchScope(env),
    logging: log.logging,
    logEntries: log.entries,
    preludeDraft: null,
    collection: null,
    onboarding: "unknown",
    firstScan: { starting: false, progress: null, error: null },
    rescanning: false,
    rpcError: null,
    toast: null,
    timeline: null,
    currentTrack: null,
    playback: IDLE_PLAYBACK,
    queuedTracks: [],
    sources: { status: "loading", data: [] },
    folders: { status: "loading", data: [] },
    ratings: { status: "loading", data: [] },
    schema: {
      status: "loading",
      json: undefined,
      tables: [],
      otherTables: [],
      allTables: [],
    },
    settingOverrides: {},
    fieldMetadata: { status: "loading", data: {} },
    tableSettings: { status: "loading", data: {} },
    contextualQueries: { status: "loading", data: [] },
    computedColumns: { status: "loading", data: [] },
    customComparisons: { status: "loading", data: [] },
    showHiddenFields: false,
    showHiddenTables: false,
    audioQuality: storedAudioQuality(env),
    findOptions: storedFindOptions(env),
    recordSidebarWidth: storedRecordSidebarWidth(env),
    rowPatch: undefined,
    rowReveal: undefined,
    builderFocus: undefined,
    baseMenuRequest: undefined,
    recordEditorFocus: undefined,
  };
}

// Re-exported so `stores/app/actions.ts` and its tests don't have to reach into
// `api-client` themselves just to name these DML types.
export type { DmlOperation, DmlResult, Preset, Source, SourceFolder };
// …and so the menu surfaces can name a rating through the store, as they name
// every other thing they render.
export type { Rating };
