import { useEffect, useState, type JSX } from "react";
import { Icons } from "../../icons";
import { castDraft } from "immer";
import {
  IDLE_PLAYBACK,
  selectPreludeText,
  selectTab,
  type CoverSearch,
  type CoverSearchAlbum,
  type CurrentTrack,
  type PlaybackState,
  type Rating,
  type RecordRef,
} from "../../stores/app";
import type { Stores } from "../../stores/createStores";
import {
  defaultFieldMetadata,
  fieldRefKey,
  type FieldMetadata,
} from "../../query/fieldMetadata";
import type {
  AppCollection,
  ComputedColumnRow,
  CustomComparisonRow,
  FieldRef,
  ScanProgress,
} from "api-client";
import {
  FILTER_DEF,
  FULL_DEF,
  PLAYLIST_SOURCE,
  SOURCES_FIXTURE,
  SHUFFLE_DEF,
  VETTED_PRESET_ID,
} from "../fixtures";
import { failDml, holdUploads, refuseUploads, STUB_VERSION } from "./mockApi";
import { STUB_WAVEFORM_SECS } from "../waveformFixture";
import type { TimelineTrack } from "../../audio/timeline";
import { useApp } from "../../stores/react";
import {
  albumCoversGridResult,
  emptyCountResult,
  lemonadeGridResult,
} from "../gridFixture";
import { DEFAULT_THUMBNAIL, type Formatter } from "../../query/format";
import {
  ATTACHMENT_IDS,
  ATTACHMENTS_FIXTURE,
  FIXTURE_APP_SCHEMA_JSON,
  FIXTURE_ATTACHMENT_SCHEMA_JSON,
  FIXTURE_OWN_SCHEMA_JSON,
  FIXTURE_SCHEMA_JSON,
  FIXTURE_SCHEMAS_JSON,
  fixtureQuery,
  installRecordFixture,
} from "../recordFixture";
import {
  definitionToStored,
  defsEqual,
  emptyDefinition,
  SECTIONS,
  type QueryDefinition,
} from "../../query/definition";
import {
  comparisonItemId,
  comparisonPath,
  constraintsItemId,
  fieldsItemId,
  PRELUDE_ITEM,
  presetSectionItemId,
  presetSectionPath,
  querySettingsItemId,
  schemaItemId,
  structureFieldId,
  tableItemId,
  tablePath,
  tableSettingPath,
} from "../../query/structure";
import {
  defaultTableSettings,
  type TableSettings,
} from "../../query/tableSettings";
import type { ContextualQueryRow } from "../../query/contextualQuery";
import type { AnnotationValue } from "querydown-js";
import { columnMetadataFromAnnotation } from "../../query/columns";
import type { QueryDiagnostic } from "../../query/diagnostics";
import {
  checkpoint,
  EMPTY_HISTORY,
  stepBack,
  type UndoHistory,
} from "../../state/undoHistory";

import { AboutDialog } from "../../components/AboutModal";
import CommandPalette from "../../components/CommandPalette";
import GlobalSearch from "../../components/GlobalSearch";
import type { SearchHit, SearchScope } from "../../query/globalSearch";
import AddToPlaylistModal from "../../components/AddToPlaylistModal";
import RateModal from "../../components/RateModal";
import FindCoverModal from "../../components/FindCoverModal";
import DeleteConfirmModal from "../../components/DeleteConfirmModal";
import PresetDeleteModal from "../../components/PresetDeleteModal";
import RecordDeleteModal from "../../components/RecordDeleteModal";
import type { PlanItem } from "../../record/deletePlan";
import DataStructurePage from "../../components/DataStructurePage";
import SchemaDialogs from "../../components/SchemaDialogs";
import type { SchemaDialog, StructureChangeState } from "../../stores/app";
import StructureChangeModal from "../../components/StructureChangeModal";
import type {
  BrokenLine,
  DependentInfo,
  PieceName,
  PlanLine,
  PlanNode,
  Remedy,
  StructureChange,
  StructurePlan,
} from "../../query/structureChange/types";
import LogPage from "../../components/LogPage";
import type { LogEntry } from "../../log/log";
import {
  ExportDataDialog,
  type ExportColumnOption,
} from "../../components/ExportDataModal";
import Explorer from "../../components/Explorer";
import NewQueryPrompt from "../../components/NewQueryPrompt";
import NowPlaying from "../../components/NowPlaying";
import PageActionsMenu from "../../components/PageActionsMenu";
import PlaybackActionsMenu from "../../components/PlaybackActionsMenu";
import QueryBuilder from "../../components/builder/QueryBuilder";
import QueryResults from "../../components/QueryResults";
import QueryToolbar from "../../components/QueryToolbar";
import TabBar from "../../components/TabBar";
import TimelineManager from "../../components/TimelineManager";
import RecordEditorPanel from "../../components/RecordEditorPanel";
import RecordPicker from "../../components/RecordPicker";
import AttachmentLightbox from "../../components/record/AttachmentLightbox";
import { contentUrl, downloadName } from "../../query/attachments";
import { recordPickerDefaults } from "../../query/embeddedRecord";
import { runDisplayQuery } from "../../query/recordData";
import { readSchemaTables } from "../../query/schema";
import RowActionsMenu from "../../components/RowActionsMenu";
import SectionOptionsMenu from "../../components/builder/SectionOptionsMenu";
import EmbeddedRecord from "../../components/record/EmbeddedRecord";
import { ValueInput } from "../../components/record/FieldValue";
import { CaptureDialog } from "../../components/ShortcutsPage";
import { RpcErrorBar } from "../../components/RpcErrorBanner";
import { UpdateBar } from "../../components/UpdateBanner";
import { ContextMenu } from "../../components/ui/ContextMenu";
import {
  Menu,
  MenuItem,
  MenuLoader,
  MenuSeparator,
  MenuSubmenu,
  MenuToggleItem,
} from "../../components/ui/Menu";
import SettingsMenu from "../../components/SettingsMenu";
import { Modal } from "../../components/ui/Modal";
import ScrollArea from "../../components/ui/ScrollArea";
import SidebarLeft from "../../components/ui/SidebarLeft";
import NoTabsPage from "../../components/NoTabsPage";
import { OnboardingPage } from "../../components/Onboarding";

// The visual-test harness's catalogue: one entry per snapshot, each putting a
// single component on screen with the state or props that snapshot is about —
// and nothing else. `tests/visual/*.spec.ts` navigate to
// `/harness.html?story=<id>` and shoot the stage (or, for a component that
// portals out of it, the dialog or menu it raised).
//
// Story ids are the baseline paths, so renaming one moves its baselines. A
// story's `setup(stores)` receives the whole store bundle.
//
// A story is meant to read as the shortest description of what the snapshot
// shows. When one can't — when reaching a state takes a chain of interactions
// against a stand-in backend — that's the sign the scenario belongs in an
// end-to-end test against a real one instead.

/** One catalogue entry. */
const searchHit = (
  kind: SearchHit["kind"],
  n: number,
  name: string,
  detail: string,
): SearchHit => ({
  kind,
  id: `00000000-0000-0000-0000-0000000005${String(n).padStart(2, "0")}`,
  name,
  detail,
});

const SEARCH_ARTISTS: readonly SearchHit[] = [
  searchHit("artist", 1, "The Weeknd", "14 tracks · 2 albums"),
  searchHit("artist", 2, "The Velvet Underground", "11 tracks · 1 album"),
];
const SEARCH_ALBUMS: readonly SearchHit[] = [
  searchHit("album", 3, "The Dark Side of the Moon", "Pink Floyd · 1973"),
  searchHit(
    "album",
    4,
    "The Miseducation of Lauryn Hill",
    "Lauryn Hill · 1998",
  ),
];
const SEARCH_TRACKS: readonly SearchHit[] = [
  searchHit("track", 5, "The Hills", "The Weeknd · Beauty Behind the Madness"),
  searchHit("track", 6, "Them Changes", "Thundercat · Drunk"),
  searchHit("track", 7, "Theme de Yoyo", "Art Ensemble of Chicago"),
];

/** The global search, open on "the" in `scope`, its results seeded as a
 * search would leave them, with result `highlight` highlighted and `revealed`
 * (a result's id) slid aside. `querydown` reads it as Querydown, typed as
 * `text`; `loading`, a new search is under way. */
function seedGlobalSearch(
  stores: Stores,
  scope: SearchScope,
  highlight: number,
  revealed: string | null,
  options: { querydown?: string; loading?: boolean } = {},
): void {
  const section = (hits: readonly SearchHit[], total: number) => ({
    status: options.loading ? ("loading" as const) : ("ready" as const),
    hits: [...hits],
    total,
    page: 0,
    error: null,
  });
  stores.app.store.setState((s) => {
    s.globalSearchScope = scope;
    s.globalSearch = {
      text: options.querydown ?? "the",
      strategy: options.querydown !== undefined ? "querydown" : "basic_text",
      sections: {
        artist: section(SEARCH_ARTISTS, 2),
        album: section(SEARCH_ALBUMS, 2),
        track: section(SEARCH_TRACKS, 23),
      },
      highlight,
      revealed,
    };
  });
}

export interface Story {
  /** Stage width in CSS px. Omit to fill the viewport (which is then the
   * test's to size — what a component whose own layout responds to the
   * viewport, like `SidebarLeft`, needs). */
  width?: number;
  /** Stage height in CSS px. Omit to let the stage hug its contents. */
  height?: number;
  /** Extra classes for the stage — its flex direction, mostly. */
  frame?: string;
  /** Puts the stores into the state the story is about, once the canned
   * query and preset lists have loaded. */
  setup?: (stores: Stores) => void;
  render: () => JSX.Element;
}

const [LEMONADE, DEEP_CUTS] = SOURCES_FIXTURE;

// ── Structure change reviews ────────────────────────────────────────────────

/** A story of the review of a structure change, as `state` has it (a plan
 * built by hand: the planner's own tests are what check that plans are
 * right). */
function structureChange(
  over: Pick<StructureChangeState, "change" | "operations" | "plan"> &
    Partial<StructureChangeState>,
): Story {
  return {
    setup: (stores) => {
      stores.app.actions.setSchemaJson(FIXTURE_OWN_SCHEMA_JSON);
      stores.app.store.setState((s) => {
        s.structureChange = castDraft({
          progress: null,
          chosen: [],
          status: "ready",
          error: null,
          ...over,
        });
      });
    },
    render: () => <StructureChangeModal />,
  };
}

const removeTagCount = (): StructureChange => ({
  kind: "remove",
  target: { kind: "computedColumn", table: "track", name: "tag_count" },
});
const RENAME_TITLE: StructureChange = {
  kind: "rename",
  target: { kind: "column", table: "track", column: "title" },
  newName: "name",
};
const REMOVE_MOOD: StructureChange = {
  kind: "remove",
  target: { kind: "column", table: "track", column: "mood" },
};

function plan(
  root: PlanNode,
  over: Partial<Omit<StructurePlan, "root">> = {},
): StructurePlan {
  return {
    root,
    alreadyBroken: [],
    goesWith: [],
    checkedCount: 0,
    effects: { operations: [], rewrites: [], pages: [], sources: [] },
    ...over,
  };
}

function updated(
  dependent: DependentInfo,
  pieces: [PieceName, string, string][],
): PlanLine {
  return {
    kind: "updated",
    dependent,
    pieces: pieces.map(([piece, before, after]) => ({ piece, before, after })),
  };
}

function broken(
  dependent: DependentInfo,
  reason: string,
  remedy: Remedy,
): BrokenLine {
  return {
    kind: "broken",
    dependent,
    reason,
    pieces: [{ piece: "definition", reason }],
    remedy,
    chosen: false,
  };
}

/** Folder ids for the explorer-tree stories. */
const FAVORITES = "00000000-0000-0000-0000-0000000000f1";
const ROAD_TRIP = "00000000-0000-0000-0000-0000000000f2";
const ARCHIVE = "00000000-0000-0000-0000-0000000000f3";
const QUERIES = "00000000-0000-0000-0000-0000000000f4";
const PARTIES = "00000000-0000-0000-0000-0000000000f5";

/** Arranges the fixture sources into folders: "Favorites" (open) holds
 * Lemonade and a "Road trip" folder (closed) holding Workout Mix; Deep Cuts and
 * an empty "Archive" folder sit beside it at the top level. */
function arrangeSourceTree(stores: Stores): void {
  const [lemonade, deepCuts, workoutMix] = SOURCES_FIXTURE;
  stores.app.store.setState((s) => {
    s.folders.data = [
      { id: FAVORITES, name: "Favorites", parent: null, position: 0 },
      { id: ROAD_TRIP, name: "Road trip", parent: FAVORITES, position: 1 },
      { id: ARCHIVE, name: "Archive", parent: null, position: 2 },
    ];
    s.sources.data = [
      { ...lemonade, parent: FAVORITES, position: 0 },
      { ...deepCuts, parent: null, position: 1 },
      { ...workoutMix, parent: ROAD_TRIP, position: 0 },
    ];
  });
  stores.app.actions.toggleFolderExpanded(FAVORITES);
}

/** Opens the "Lemonade" fixture query in a tab and returns its id. */
function openLemonade(stores: Stores): string {
  stores.app.actions.openTab({
    id: LEMONADE.id,
    name: LEMONADE.name,
    definition: "",
  });
  return LEMONADE.id;
}

/** A story of the results grid showing albums with their covers, the cover
 * column shown as `cover` says (see `albumCoversGridResult`). The thumbnails
 * come from the harness's dev server (`harnessAttachments` in
 * `vite.config.ts`). */
function thumbnailsStory(cover: Formatter, afterTitle = false): Story {
  return {
    width: 720,
    height: 300,
    frame: "flex flex-col",
    setup: (stores) => {
      const id = openLemonade(stores);
      stores.app.actions.setResults(
        id,
        albumCoversGridResult(cover, afterTitle),
        { records: [] },
      );
    },
    render: () => <QueryResults tabId={LEMONADE.id} />,
  };
}

/** Opens the "Road Trip" fixture playlist in a tab and returns its id. */
function openRoadTrip(stores: Stores): string {
  stores.app.actions.openTab(PLAYLIST_SOURCE);
  return PLAYLIST_SOURCE.id;
}

/** Opens "Road Trip" on `sections` (a stored playlist definition's) with
 * twelve rows on screen, and opens its builder's `section`. */
function openRoadTripOn(
  stores: Stores,
  sections: object,
  section: "filter" | "sort",
): void {
  stores.app.actions.openTab({
    ...PLAYLIST_SOURCE,
    definition: JSON.stringify(sections),
  });
  stores.app.actions.setResults(PLAYLIST_SOURCE.id, emptyCountResult(12));
  stores.app.actions.toggleBuilderSection(PLAYLIST_SOURCE.id, section);
}

/** "Road Trip"'s sort options menu, open — mounted only once the story's setup
 * has opened the playlist, as a real menu is only ever opened on an open tab.
 * The setup runs in the harness's layout effect, after the story's own have
 * run, so a menu mounted alongside it would focus its first row before
 * "Playlist order" was there to be first. */
function RoadTripSortOptions(): JSX.Element | null {
  const open = useApp((s) => selectTab(s, PLAYLIST_SOURCE.id) !== undefined);
  if (!open) return null;
  return (
    <Menu defaultOpen width="240px" trigger={() => null}>
      <SectionOptionsMenu tabId={PLAYLIST_SOURCE.id} section="sort" />
    </Menu>
  );
}

/** Adds three `track` presets to the fixture's two — a default filter, a sort
 * and a default display — so the Data structure page has a table with something
 * in every section, and one with an empty section or two. With no schema
 * loaded, those two are the tables it lists. */
/** The filter section's options menu on "Lemonade", once it's open. */
function LemonadeFilterOptions(): JSX.Element | null {
  const open = useApp((s) => selectTab(s, LEMONADE.id) !== undefined);
  if (!open) return null;
  return (
    <Menu defaultOpen width="240px" trigger={() => null}>
      <SectionOptionsMenu tabId={LEMONADE.id} section="filter" />
    </Menu>
  );
}

/** The id of "loved", the default filter {@link seedManagedPresets} adds. */
/** One column per annotation an embedded record reads: see
 * `embedded-record/annotated`. */
const EMBED_ANNOTATIONS: AnnotationValue[] = [
  { hide: "yes" },
  { width: 150 },
  {
    width: 60,
    align: "right",
    formatter: { type: "number", decimalPlaces: 2 },
  },
  { width: 60, align: "center", formatter: { type: "duration" } },
  { prefix: "#", suffix: " plays", color: "light" },
  { size: "small", color: "light" },
];
const ANNOTATED_EMBED_COLUMNS = EMBED_ANNOTATIONS.map(
  columnMetadataFromAnnotation,
);

/** A column of attachments, as a query shows one unless annotated otherwise
 * (`resolveColumnMetadata`): thumbnails, placed at the row's left. */
const COVER_COLUMN = {
  ...columnMetadataFromAnnotation(null),
  formatter: DEFAULT_THUMBNAIL,
};

/** Albums with their covers, as the record picker's query hands them back:
 * the key, the cover, the title. A square picture, a wide one, a PDF, none,
 * and one gone. */
const PICKER_COVERS = {
  rows: [
    ["album-1", ATTACHMENT_IDS.cover, "Lemonade"],
    ["album-2", ATTACHMENT_IDS.wide, "Kind of Blue"],
    ["album-3", ATTACHMENT_IDS.booklet, "Blue Train"],
    ["album-4", null, "A Love Supreme"],
    ["album-5", ATTACHMENT_IDS.gone, "Giant Steps"],
  ],
  columns: [
    columnMetadataFromAnnotation(null),
    COVER_COLUMN,
    columnMetadataFromAnnotation(null),
  ],
};

const LOVED_PRESET_ID = "00000000-0000-0000-0000-0000000000b1";
const BY_ARTIST_PRESET_ID = "00000000-0000-0000-0000-0000000000b2";

function seedManagedPresets(stores: Stores): void {
  const preset = (
    n: number,
    name: string,
    section: string,
    definition: string,
    isDefault: boolean,
  ) => ({
    id: `00000000-0000-0000-0000-0000000000b${n}`,
    name,
    baseTable: "track",
    section,
    definition,
    filterStrategy: "querydown" as const,
    isDefault,
    createdAt: 1_700_000_000,
    modifiedAt: 1_700_000_000,
  });
  stores.app.store.setState((s) => {
    s.presets.push(
      preset(1, "loved", "filter", "rating.value:>=5", true),
      preset(2, "by artist", "sort", "\\\\artist.name \\\\year", false),
      preset(3, "compact", "display", "$title $artist.name $year", true),
    );
  });
}

/** A filter preset written in basic text, for the stories that show one. */
const BASIC_TEXT_PRESET_ID = "00000000-0000-0000-0000-0000000000b5";

/** A Data structure page story: the page alone, over the canned schema, with
 * the tree items `open` showing what's under them besides "Tables" itself,
 * which is open as the page first comes up. `setup` runs after that. */
function dataStructure(
  size: { width?: number; height: number },
  open: readonly string[],
  setup?: (stores: Stores) => void,
  schemaJson: string = FIXTURE_SCHEMA_JSON,
): Story {
  return {
    width: size.width ?? 720,
    height: size.height,
    frame: "flex flex-col",
    setup: (stores) => {
      stores.app.actions.setSchemaJson(schemaJson);
      stores.app.actions.setStructureExpanded(open, true);
      setup?.(stores);
    },
    // With the dialogs the page raises, which the app draws at its root.
    render: () => (
      <>
        <DataStructurePage />
        <SchemaDialogs />
        <StructureChangeModal />
      </>
    ),
  };
}

/** A story of one of the dialogs that change the database's structure, over
 * the schema with the user's own table and column in it, or `schemaJson`. */
function schemaDialog(
  dialog: SchemaDialog,
  schemaJson = FIXTURE_OWN_SCHEMA_JSON,
): Story {
  return {
    setup: (stores) => {
      stores.app.actions.setSchemaJson(schemaJson);
      stores.app.actions.openSchemaDialog(dialog);
    },
    render: () => (
      <>
        <SchemaDialogs />
        <StructureChangeModal />
      </>
    ),
  };
}

/** The schema with the user's own table and column in it, and `app.attachment`
 * beside them: what an attachment field links to, which "Links to" never
 * offers. */
const OWN_SCHEMA_WITH_ATTACHMENTS_JSON = ((): string => {
  const schema = JSON.parse(FIXTURE_OWN_SCHEMA_JSON) as { tables: unknown[] };
  const column = (name: string) => ({ name, type: "VARCHAR", nullable: false });
  return JSON.stringify({
    ...schema,
    tables: [
      ...schema.tables,
      {
        name: "attachment",
        schema: ["app"],
        columns: [column("id"), column("mime")],
        unique_constraints: [["id"]],
        primary_key: ["id"],
      },
    ],
  });
})();

/** The presets of the two tables that have any, each of their sections open. */
const PRESET_LISTS = ["album", "track"].flatMap((table) =>
  presetSectionPath(table).concat(
    SECTIONS.map((section) => presetSectionItemId(table, section)),
  ),
);

/** The `track` table's fields, in the Data structure page's tree. */
const TRACK_FIELDS = [tableItemId("track"), fieldsItemId("track")];

/** `track` as the field stories have it: a contextual query among its fields,
 * and `disc_number` and the credits hidden — and on show, since the user has
 * asked to see the hidden fields. */
function seedTrackFields(stores: Stores): void {
  stores.app.store.setState((s) => {
    s.contextualQueries = {
      status: "ready",
      data: castDraft([FEATURED_QUERY]),
    };
    s.fieldMetadata.data = {
      track: Object.fromEntries(
        [
          { columnName: "disc_number" },
          { multiLink: { relatedTableName: "credit", fkColumnName: "track" } },
        ].map((field: FieldRef) => [
          fieldRefKey(field),
          { ...defaultFieldMetadata(), visible: false },
        ]),
      ),
    };
    s.showHiddenFields = true;
  });
}

/** A computed column of the user's own on tracks: how many tags it has. */
const TAGCOUNT_COLUMN: ComputedColumnRow = {
  schemaName: "main",
  tableName: "track",
  name: "tag_count",
  expression: "#track_tag",
};

/** Gives the app the user's side of the computed columns a story needs. */
function seedComputedColumns(
  stores: Stores,
  rows: readonly ComputedColumnRow[],
): void {
  stores.app.store.setState((s) => {
    s.computedColumns = { status: "ready", data: castDraft(rows) };
  });
}

/** Seeds the user's side of the tables' custom comparisons. */
function seedCustomComparisons(
  stores: Stores,
  rows: readonly CustomComparisonRow[],
): void {
  stores.app.store.setState((s) => {
    s.customComparisons = { status: "ready", data: castDraft(rows) };
  });
}

/** Customizes tables as a story needs them: `settings` for each one named. */
function seedTableSettings(
  stores: Stores,
  settings: Record<string, Partial<TableSettings>>,
): void {
  stores.app.store.setState((s) => {
    s.tableSettings = {
      status: "ready",
      data: Object.fromEntries(
        Object.entries(settings).map(([table, own]) => [
          table,
          { ...defaultTableSettings(), ...own },
        ]),
      ),
    };
  });
}

/** Opens "Lemonade" carrying `def` as its (saved) query. */
function openWithDefinition(stores: Stores, def: QueryDefinition): string {
  const id = openLemonade(stores);
  stores.app.actions.setTabDefinitions(id, def, def);
  return id;
}

/** Puts the toolbar's whole conditional group on screen for tab `id`, showing
 * `def`: an undo history standing between the query as it was opened and an
 * edit that's since been undone (so both Undo and Redo apply), and a last save
 * that failed (so Save is back). Written straight into the store — reaching it
 * through the actions would take real runs and a real save. */
function undoableFailedSave(
  stores: Stores,
  id: string,
  def: QueryDefinition,
): void {
  const undone: QueryDefinition = {
    ...def,
    filter: { ...def.filter, custom: "" },
  };
  const history = [emptyDefinition(), def, undone].reduce(
    (h, d) => checkpoint(h, d, defsEqual),
    EMPTY_HISTORY as UndoHistory<QueryDefinition>,
  );
  stores.app.store.setState((s) => {
    const page = s.pages[id];
    if (page) page.undo = castDraft(stepBack(history));
    const tab = s.tabs.find((t) => t.id === id);
    if (tab?.kind === "query") {
      tab.saved = emptyDefinition();
      tab.saveFailed = true;
    }
  });
}

/** The filter builder with the "vetted" preset's inline editor open. */
function expandedVettedPreset(stores: Stores): string {
  const id = openWithDefinition(stores, FILTER_DEF);
  stores.app.actions.toggleBuilderSection(id, "filter");
  stores.app.actions.toggleExpandPreset(id, VETTED_PRESET_ID);
  return id;
}

/** Puts `diagnostic` on tab `id`'s error strip, written straight into the
 * store — turning it up through the actions would take the real compiler. */
function showProblem(
  stores: Stores,
  id: string,
  diagnostic: Omit<QueryDiagnostic, "hint" | "notes"> &
    Partial<QueryDiagnostic>,
): void {
  stores.app.store.setState((s) => {
    const page = s.pages[id];
    if (page) {
      page.diagnostic = castDraft({ hint: null, notes: [], ...diagnostic });
    }
  });
}

/** A few minutes of log around a track change on a locked phone, at fixed
 * local times. */
const LOG_FIXTURE: LogEntry[] = (() => {
  const at = (m: number, s: number, ms: number) =>
    new Date(2026, 10, 10, 9, m, s, ms).getTime();
  const entries: Omit<LogEntry, "id">[] = [
    {
      time: at(40, 12, 3),
      source: "app",
      message: "Logging started",
      details: [
        "App build 3c7ae10",
        "Browser: Mozilla/5.0 (Linux; Android 10; K) Chrome/155.0.0.0 Mobile",
        "Running as an installed app",
        "Page visible",
        "Online",
      ],
    },
    {
      time: at(40, 20, 551),
      source: "playback",
      message: "Asked to play track 3f2a1b9c, with 11 tracks after it",
    },
    {
      time: at(40, 20, 602),
      source: "playback",
      message:
        "Now playing track 3f2a1b9c: \u201cFormation\u201d by Beyonc\u00e9, 3:26",
    },
    {
      time: at(41, 2, 18),
      source: "page",
      message: "The app went into the background, or the screen turned off",
    },
    {
      time: at(41, 2, 20),
      source: "playback",
      message: "Status: track 3f2a1b9c at 0:41.4",
      details: [
        "Page hidden \u00b7 lock-screen controls show playing",
        "Player A (current): playing at 0:41.4 \u00b7 buffered 0:00\u20133:26 \u00b7 enough audio ahead \u00b7 download idle \u00b7 4.1 MB decoded \u00b7 track 3f2a1b9c (original file)",
        "Player B (standby): paused at 0:00.0 \u00b7 buffered 0:00\u20134:11 \u00b7 enough audio ahead \u00b7 download idle \u00b7 track 8d04e7aa (original file)",
        "Keep-alive player: playing at 1.2 s",
      ],
    },
    {
      time: at(41, 9, 870),
      source: "server",
      message: "A request to the server failed: source.record_play",
      details: ["503 Service Unavailable"],
    },
    {
      time: at(43, 46, 912),
      source: "playback",
      message:
        "The track ended: moving on to track 8d04e7aa, which is preloaded",
    },
  ];
  return entries.map((entry, i) => ({ id: i + 1, ...entry }));
})();

/** A prelude a user might write: definitions of their own, ahead of every
 * query. */
const USER_PRELUDE = `@recent = 1m
@@decade = @year => @year / 10 * 10
#track.loud = rating.value:>=4`;

/** A prelude whose last definition is left open, as the prelude editor's
 * error story holds it. */
const BROKEN_PRELUDE = `${USER_PRELUDE}\n#track.x = (`;

/** Opens "Lemonade" and seeds a playing track — the now-playing bar's stories'
 * shared setup — two-thirds downloaded, or with `playback` in place of that.
 * `rowIndex: null` leaves the track deliberately unlocated in the results,
 * which is what disables "Locate" in `now-playing/menu`. */
function seedPlayback(
  stores: Stores,
  playback: Partial<PlaybackState> = {},
): void {
  const id = openLemonade(stores);
  const track: CurrentTrack = {
    sourceTabId: id,
    id: "seeded-track",
    rowIndex: null,
    title: "Uncatena",
    artists: ["Sylvan Esso", "Nick Sanborn"],
    cover: null,
  };
  stores.app.actions.seedNowPlaying(track, {
    ...IDLE_PLAYBACK,
    playing: true,
    position: 74,
    duration: 255,
    hasNext: true,
    buffered: [[0, 170]],
    ...playback,
  });
}

/** The pictures the harness serves (`vite.config.ts`), as `album.find_cover`
 * answers them. */
const COVER_ROWS = {
  cover: ATTACHMENTS_FIXTURE[0],
  wide: {
    id: ATTACHMENT_IDS.wide,
    mime: "image/png",
    size: 2048,
    width: 480,
    height: 240,
    added: "2016-04-23 19:04:00",
  },
} as const;

/** Opens the "Find cover art" dialog on four albums at `phase`, the first
 * albums' searches as `done` says (the rest waiting), re-fetching covers when
 * `refetch` says to. */
function seedCoverSearch(
  stores: Stores,
  phase: CoverSearch["phase"],
  done: Partial<CoverSearchAlbum>[],
  refetch = false,
): void {
  const titles = ["Lemonade", "Blonde", "To Pimp a Butterfly", null];
  stores.app.store.setState((s) => {
    s.coverSearch = castDraft({
      run: 1,
      tabId: LEMONADE.id,
      loaded: true,
      refetch,
      folder: true,
      trackMetadata: true,
      phase,
      albums: titles.map((title, i): CoverSearchAlbum => ({
        id: `album-${i + 1}`,
        title,
        current: null,
        status: "waiting",
        cover: null,
        source: null,
        error: null,
        ...done[i],
      })),
    });
  });
}

/** A track on the timeline manager's file, as saved: `start` and `end` in
 * seconds into the file, `null` at the file's own. */
function timelineTrack(
  id: string,
  trackNumber: string,
  title: string,
  start: number | null,
  end: number | null,
): TimelineTrack {
  return {
    id,
    added: false,
    copyOf: null,
    splitFrom: null,
    title,
    trackNumber,
    start,
    end,
  };
}

/** Opens the timeline manager on the seeded track's file, holding `tracks`
 * (the saved ones; `edited`, when given, is what the user has made of them),
 * with `selected` the track whose markers are being set and the playhead
 * `position` seconds into the file. The stub backend serves the waveform. */
function seedTimeline(
  stores: Stores,
  tracks: TimelineTrack[],
  options: {
    selected?: string;
    position?: number;
    edited?: TimelineTrack[];
  } = {},
): void {
  seedPlayback(stores, {
    playing: false,
    position: options.position ?? 74,
    duration: STUB_WAVEFORM_SECS,
    buffered: [],
  });
  stores.app.store.setState((s) => {
    s.timeline = {
      trackId: "seeded-track",
      status: "ready",
      error: null,
      file: {
        id: "seeded-file",
        path: "./Sylvan Esso/What Now/07. Uncatena.flac",
        duration: STUB_WAVEFORM_SECS,
      },
      saved: castDraft(tracks),
      tracks: castDraft(options.edited ?? tracks),
      selected: options.selected ?? "seeded-track",
      saving: false,
    };
  });
}

/** The track a record story edits: a row of the seeded grid, keyed as
 * `?records=` keys them (row N is `track-N`). */
const trackRecord = (n: number): RecordRef => ({
  table: "track",
  key: [{ column: "id", value: `track-${n}` }],
});

/** The rating vocabulary the "Rate" dialog lists — migration 0003's
 * seeded ratings, which is what a real database answers the ratings query with.
 * Put straight into the store rather than loaded, so the story needs no
 * stand-in backend for it. */
const RATINGS_FIXTURE: readonly Rating[] = [
  { id: "rating-skip", value: "-1", symbol: "🗑️", description: "Skip" },
  { id: "rating-like", value: "0", symbol: "✔️", description: "Like" },
  { id: "rating-prefer", value: "1", symbol: "⭐", description: "Prefer" },
  { id: "rating-love", value: "2", symbol: "❤️", description: "Love" },
];

/** The record of `table` with `id` `id`, as a result row identifies it. */
const idRecord = (table: string, id: string): RecordRef => ({
  table,
  key: [{ column: "id", value: id }],
});

/** A row context-menu story: the menu raised on a row carrying `records` —
 * a track and its album, unless it says otherwise. The submenus that look
 * records up (a track's artists, its album) ask the record fixture, which
 * holds every answer back `lookupDelay` ms. `playlist` raises it on a
 * playlist's page. */
function rowActionsMenu(
  opts: {
    records?: readonly RecordRef[];
    lookupDelay?: number;
    playlist?: boolean;
    /** Rows of the grid to queue first, whose tracks the menu's own row
     * (row 0) goes before or after — or, for row 0 itself, comes out of. */
    queued?: readonly number[];
  } = {},
): Story {
  const records = opts.records ?? [
    trackRecord(1),
    idRecord("album", "album-1"),
  ];
  const groups = records.map((record) => ({
    table: record.table,
    records: [record],
  }));
  const tracks = records.some((record) => record.table === "track");
  return {
    setup: (stores) => {
      stores.app.actions.setSchemaJson(FIXTURE_SCHEMA_JSON);
      installRecordFixture(opts.lookupDelay ?? 0);
      // Rows of tracks, as the queue's entries read them: the menu is row 0's.
      if (tracks) {
        const id = openLemonade(stores);
        const { result, lineage } = lemonadeGridResult({
          trackIds: GRID_TRACK_IDS,
        });
        stores.app.actions.setResults(id, result, lineage);
        if (opts.queued) stores.app.actions.queueRows(id, opts.queued, "last");
      }
    },
    render: () => (
      <ContextMenu x={8} y={8} onClose={() => {}}>
        <RowActionsMenu
          tabId={tracks ? LEMONADE.id : "row-menu"}
          groups={groups}
          trackRows={tracks ? MENU_ROWS : undefined}
          onRemoveFromPlaylist={opts.playlist ? () => {} : undefined}
          onSelectMultiple={() => {}}
        />
      </ContextMenu>
    ),
  };
}

/** The track ids of the grid's rows, for stories about playing and queuing. */
const GRID_TRACK_IDS = ["t1", "t2", "t3", "t4", "t5"];

/** The rows a row-menu story's menu was raised on. */
const MENU_ROWS: readonly number[] = [0];

/** A record-editor story: the panel alone, on the tracks `ns` names (rows of
 * the seeded grid, selected), over the
 * canned schema and record data (`recordFixture.ts`) that stand in for a
 * backend. More than one track is the bulk case — the same form, on every record
 * the result-row selection covers. `saveFails` makes the next save come back
 * refused, with that message. */
function recordEditor(
  ns: readonly number[],
  saveFails?: string,
  schemaJson: string = FIXTURE_SCHEMA_JSON,
): Story {
  return {
    width: 340,
    // Room for a track's own fields, its computed columns, and something
    // opened out under one of them.
    height: 880,
    frame: "flex",
    setup: (stores) => {
      if (saveFails !== undefined) failDml(saveFails);
      stores.app.actions.setSchemaJson(schemaJson);
      installRecordFixture(0);
      // Opened as the app opens it: on the result rows the tracks sit on,
      // selected — the editor follows the selection, and closes without one.
      const id = openLemonade(stores);
      const { result, lineage } = lemonadeGridResult({
        recordKeys: {
          track: ["track-1", "track-2", "track-3", "track-4", "track-5"],
        },
      });
      stores.app.actions.setResults(id, result, lineage);
      ns.forEach((n, i) =>
        stores.app.actions.clickRow(id, n - 1, { shift: false, ctrl: i > 0 }),
      );
      stores.app.actions.setRecordEditorRecords(
        id,
        "track",
        ns.map(trackRecord),
      );
    },
    // The panel leaves room beside it for the results, so its parent has to
    // have some to leave; the stage shows the panel alone.
    render: () => (
      <div className="flex h-full w-[500px] shrink-0">
        <RecordEditorPanel tabId={LEMONADE.id} />
        <StructureChangeModal />
      </div>
    ),
  };
}

/** An album's record, by its row of the seeded grid. */
const albumRecord = (n: number): RecordRef => ({
  table: "album",
  key: [{ column: "id", value: `album-${n}` }],
});

/** An attachment-field story: the record editor on the albums `ns` names, in
 * the fixture where `album` has an attachment field, `cover`, holding each of
 * its states (`FIXTURE_ATTACHMENT_SCHEMA_JSON`). The user has put `cover`
 * first, where the stage shows it: a column of the user's own has no place in
 * the app's order, which would leave it last. `before` sets up the stub
 * backend's answer to an upload, for the stories the test uploads in. Its
 * "Find cover art…" opens the dialog beside it. */
function attachmentEditor(ns: readonly number[], before?: () => void): Story {
  return {
    width: 340,
    height: 300,
    frame: "flex",
    setup: (stores) => {
      before?.();
      stores.app.store.setState((s) => {
        s.fieldMetadata.data = {
          album: {
            [fieldRefKey({ columnName: "cover" })]: {
              visible: null,
              order: 0,
              display: null,
              sorting: null,
            },
          },
        };
      });
      stores.app.actions.setSchemaJson(FIXTURE_ATTACHMENT_SCHEMA_JSON);
      installRecordFixture(0);
      const id = openLemonade(stores);
      const { result, lineage } = lemonadeGridResult({
        recordKeys: {
          album: ["album-1", "album-2", "album-3", "album-4", "album-5"],
        },
      });
      stores.app.actions.setResults(id, result, lineage);
      ns.forEach((n, i) =>
        stores.app.actions.clickRow(id, n - 1, { shift: false, ctrl: i > 0 }),
      );
      stores.app.actions.setRecordEditorRecords(
        id,
        "album",
        ns.map(albumRecord),
      );
    },
    render: () => (
      <div className="flex h-full w-[500px] shrink-0">
        <RecordEditorPanel tabId={LEMONADE.id} />
        <StructureChangeModal />
        <FindCoverModal />
      </div>
    ),
  };
}

/** The record picker on a table of another schema, as a playlist track's
 * `playlist` field raises it: opening with what's generated for the table
 * (its record display), and compiling its queries under the prelude, which
 * defines the name a playlist goes by. */
function OtherSchemaPicker(): JSX.Element {
  const table = "/app/playlist";
  const prelude = useApp(selectPreludeText);
  const [initial] = useState(() =>
    recordPickerDefaults(
      readSchemaTables(FIXTURE_APP_SCHEMA_JSON).allTables,
      table,
    ),
  );
  return (
    <RecordPicker
      table={table}
      keyColumn="id"
      initialSort={initial.sort}
      initialDisplay={initial.display}
      runQuery={(query) => runDisplayQuery(query, FIXTURE_APP_SCHEMA_JSON)}
      definitions={prelude}
      onPick={() => {}}
      onCancel={() => {}}
      onCreate={() => {}}
    />
  );
}

/** Commonest first: every value held by a different number of records. */
const PAGED_VALUES = Array.from({ length: 120 }, (_, i) => ({
  value: `Value ${i + 1}`,
  count: 120 - i,
}));

/** A text box in edit mode with autocomplete on, over more values than fit on one
 * page. */
function PagedAutocomplete(): JSX.Element {
  const [text, setText] = useState("");
  return (
    <ValueInput
      text={text}
      label="title"
      editing={true}
      expanded={false}
      multiline={true}
      selectAll={false}
      autocomplete={{
        active: true,
        toggle: () => undefined,
        close: () => undefined,
        search: () => Promise.resolve(PAGED_VALUES),
      }}
      onBeginEdit={() => undefined}
      onInput={setText}
      onCommit={() => undefined}
    />
  );
}

/** `story`, on a `track` table the user has customized with `fields`, and
 * showing what they've hidden. */
function withFieldMetadata(
  story: Story,
  fields: readonly (readonly [FieldRef, FieldMetadata])[],
): Story {
  return {
    ...story,
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.fieldMetadata.data = {
          track: Object.fromEntries(
            fields.map(([field, metadata]) => [fieldRefKey(field), metadata]),
          ),
        };
        s.showHiddenFields = true;
      });
      story.setup?.(stores);
    },
  };
}

/** `story`, with `queries` as the contextual queries the app has loaded. */
function withContextualQueries(
  story: Story,
  queries: readonly ContextualQueryRow[],
): Story {
  return {
    ...story,
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.contextualQueries = { status: "ready", data: castDraft(queries) };
      });
      story.setup?.(stores);
    },
  };
}

/** A record-editor story with these computed columns of the user's defined. */
function withComputedColumns(
  story: Story,
  rows: readonly ComputedColumnRow[],
): Story {
  return {
    ...story,
    setup: (stores) => {
      seedComputedColumns(stores, rows);
      story.setup?.(stores);
    },
  };
}

/** A contextual query of tracks: the credits of the track it's shown on that
 * feature another artist. */
const FEATURED_QUERY: ContextualQueryRow = {
  id: "query-featured",
  tableName: "track",
  name: "featured",
  definition: {
    ...emptyDefinition(),
    base: "credit",
    filter: { custom: 'track.id:=@id\nrole:="role-featured"', presets: [] },
    sort: { custom: "\\\\order" },
    display: { custom: "$artist.name" },
  },
};

/** A contextual query of tracks that groups what it finds: the track's credits,
 * counted by artist. Its rows are artists' counts, not credits. */
const CREDITS_BY_ARTIST_QUERY: ContextualQueryRow = {
  id: "query-by-artist",
  tableName: "track",
  name: "by artist",
  definition: {
    ...emptyDefinition(),
    base: "credit",
    filter: { custom: "track.id:=@id", presets: [] },
    display: { custom: "$artist.name \\gs2 $%count \\sd1" },
  },
};

/** The toolbar of whichever query tab is active — for a story about a tab whose
 * id is minted as it opens (a new query's). */
function ActiveQueryToolbar(): JSX.Element | null {
  const id = useApp((s) => s.activeTabId);
  return id === null ? null : <QueryToolbar tabId={id} />;
}

function ActiveNewQueryPrompt(): JSX.Element | null {
  const id = useApp((s) => s.activeTabId);
  return id === null ? null : <NewQueryPrompt tabId={id} />;
}

/** Filler for the stories about a component's own layout rather than about
 * anything it holds. */
function Lorem(props: { heading: string; lines: number }): JSX.Element {
  const text =
    "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do " +
    "eiusmod tempor incididunt ut labore et dolore magna aliqua.";
  return (
    <div className="text-ink flex flex-col gap-2 p-3 text-sm">
      <h2 className="font-semibold">{props.heading}</h2>
      {Array.from({ length: props.lines }, (_, i) => (
        <p key={i} className="text-ink-weak">
          {text}
        </p>
      ))}
    </div>
  );
}

/** A menu body with a submenu beside a plain row, a sibling submenu, and a
 * submenu nested inside the first — the shapes the menu specs drive the
 * pointer and the keyboard through. */
function NestedMenuBody(): JSX.Element {
  return (
    <>
      <MenuItem label="Alpha" />
      <MenuSubmenu label="Colors">
        <MenuItem label="Red" />
        <MenuItem label="Green" />
        <MenuItem label="Blue" />
        <MenuSubmenu label="More">
          <MenuItem label="Cyan" />
          <MenuItem label="Magenta" />
        </MenuSubmenu>
      </MenuSubmenu>
      <MenuSubmenu label="Sizes">
        <MenuItem label="Small" />
        <MenuItem label="Large" />
      </MenuSubmenu>
      <MenuItem label="Omega" />
    </>
  );
}

/** The event `menu/late-rows` waits for before its submenu's rows arrive, so a
 * test can look at the submenu while it's loading and then let them in. */
export const LATE_ROWS_EVENT = "story:late-rows";

/** A submenu body whose rows load late: a "Loading…" row until the window
 * sees {@link LATE_ROWS_EVENT}, then a dozen rows, each far wider than it. */
function LateRows(): JSX.Element {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const load = () => setLoaded(true);
    window.addEventListener(LATE_ROWS_EVENT, load);
    return () => window.removeEventListener(LATE_ROWS_EVENT, load);
  }, []);
  return (
    <MenuLoader loading={!loaded}>
      {Array.from({ length: 12 }, (_, i) => (
        <MenuItem
          key={i}
          label={`A row much, much wider than the "Loading…" row it replaces — number ${i + 1}`}
        />
      ))}
    </MenuLoader>
  );
}

/** The export dialog's callbacks, all inert. */
const EXPORT_DIALOG_HANDLERS = {
  onRowsChange: () => {},
  onAllColumnsIncludedChange: () => {},
  onColumnIncludedChange: () => {},
  onColumnRawChange: () => {},
  onCopy: () => {},
  onDownload: () => {},
  onClose: () => {},
};

/** A track query's columns as the export dialog lists them. */
const EXPORT_COLUMNS: ExportColumnOption[] = [
  {
    index: 1,
    label: "Column 0",
    sample: "Hold Up",
    formatted: false,
    included: true,
    raw: false,
  },
  {
    index: 2,
    label: "Column 1",
    sample: "Beyoncé, Jack White",
    formatted: false,
    included: false,
    raw: false,
  },
  {
    index: 3,
    label: "Column 2",
    sample: "3:41",
    formatted: true,
    included: true,
    raw: false,
  },
  {
    index: 4,
    label: "Column 3",
    sample: "2026-09-14 08:12:55",
    formatted: true,
    included: true,
    raw: true,
  },
];

/** {@link EXPORT_COLUMNS} with every one checked. */
const EXPORT_COLUMNS_ALL: ExportColumnOption[] = EXPORT_COLUMNS.map((c) => ({
  ...c,
  included: true,
}));

/** A line of the "Delete records" dialog, for a story, nested under the line
 * `parent` names (as `from>to` of its relationship), if any. */
function planItem(
  kind: PlanItem["kind"],
  from: string,
  to: string,
  count: number,
  required = false,
  parent: string | null = null,
): PlanItem {
  const [fromTable, fromColumn] = from.split(".") as [string, string];
  const id = `${from}>${to}`;
  return {
    id: `${kind}:${id}`,
    kind,
    relationship: {
      id,
      fromTable,
      fromColumn,
      toTable: to,
      toColumn: "id",
      required,
    },
    table: kind === "orphans" ? to : fromTable,
    count,
    checked: required,
    required: kind === "referencing" && required,
    parent,
  };
}

/** The ids of the "Delete records" dialog's lines that others nest under. */
const TRACKS = "referencing:track.album>album";
const CREDITS = "referencing:credit.track>track";

/** The collection the onboarding stories are about. */
const ONBOARDING_COLLECTION: AppCollection = {
  path: "/home/sam/Music",
  dbDir: "/home/sam/Music/.radiocrate",
  scanned: false,
};

/** The onboarding page's state: the version known, and the first scan at
 * `progress` (null before it starts). */
function onboarding(stores: Stores, progress: ScanProgress | null): void {
  stores.update.store.setState({ version: STUB_VERSION });
  stores.app.store.setState((s) => {
    s.collection = ONBOARDING_COLLECTION;
    s.onboarding = "onboarding";
    s.firstScan = { starting: false, progress, error: null };
  });
}

export const STORIES: Record<string, Story> = {
  // ── The app's left sidebar, as a general-purpose panel ────────────────────
  // Both stories are about `SidebarLeft`'s two layouts and nothing else, so
  // what it holds is filler. The layout it picks comes from the viewport, so
  // these stories take their size from the test rather than declaring one.
  "sidebar-left/open-persistent": {
    frame: "flex",
    render: () => (
      <SidebarLeft
        open
        onClose={() => {}}
        width={200}
        onResize={() => {}}
        onResizeEnd={() => {}}
        main={<Lorem heading="Main content" lines={3} />}
      >
        <Lorem heading="Sidebar" lines={2} />
      </SidebarLeft>
    ),
  },
  "sidebar-left/open-ephemeral": {
    frame: "flex",
    render: () => (
      <SidebarLeft
        open
        onClose={() => {}}
        width={200}
        onResize={() => {}}
        onResizeEnd={() => {}}
        main={<Lorem heading="Main content" lines={3} />}
      >
        <Lorem heading="Sidebar" lines={2} />
      </SidebarLeft>
    ),
  },

  // ── A sidebar's scrolling region, overflowing ─────────────────────────────
  "scroll-area/overflowing": {
    width: 240,
    height: 300,
    frame: "flex flex-col",
    render: () => (
      <ScrollArea>
        <Lorem heading="Scrolling" lines={12} />
      </ScrollArea>
    ),
  },

  // ── The explorer, without the panel it fills ─────────────────────────────
  // The "Opened" list only shows where the explorer is a drawer, so its test
  // takes a phone's viewport.
  "explorer/basic": {
    width: 200,
    height: 600,
    frame: "flex flex-col",
    setup: (stores) => {
      const active = openLemonade(stores);
      stores.app.actions.openTab({
        id: DEEP_CUTS.id,
        name: DEEP_CUTS.name,
        definition: "",
      });
      stores.app.actions.selectTab(active);
    },
    render: () => <Explorer />,
  },
  // The saved queries arranged in folders, one open and two closed. The
  // delete confirmation (an app-wide dialog) comes along for the explorer's
  // own "Delete", and draws nothing until it's raised.
  "explorer/tree": {
    width: 220,
    height: 360,
    frame: "flex flex-col",
    setup: arrangeSourceTree,
    render: () => (
      <>
        <Explorer />
        <DeleteConfirmModal />
      </>
    ),
  },
  // A folder's name being edited in place.
  "explorer/folder-rename": {
    width: 220,
    height: 360,
    frame: "flex flex-col",
    setup: (stores) => {
      arrangeSourceTree(stores);
      stores.app.actions.beginTreeRename({ kind: "folder", id: ROAD_TRIP });
    },
    render: () => <Explorer />,
  },

  // Result rows being dragged over a playlist in the tree: the playlist that
  // would take them is outlined, as a folder taking a dragged item is.
  "explorer/tracks-drop": {
    width: 220,
    height: 360,
    frame: "flex flex-col",
    setup: (stores) => {
      arrangeSourceTree(stores);
      stores.app.store.setState((s) => {
        s.sources.data = [...s.sources.data, PLAYLIST_SOURCE];
        s.rowDrag = {
          fromTabId: LEMONADE.id,
          trackIds: ["t1", "t2"],
          entryIds: [],
          over: PLAYLIST_SOURCE.id,
          gap: null,
        };
      });
    },
    render: () => <Explorer />,
  },

  // ── The tab bar ──────────────────────────────────────────────────────────
  // A saved query beside a new one, active: the new query has no name yet, so
  // its handle reads "new" in gray, with the ✱ of a query the backend
  // doesn't have.
  "tab-bar/new-query": {
    width: 520,
    frame: "flex flex-col",
    setup: (stores) => {
      openLemonade(stores);
      stores.app.actions.newQueryTab();
    },
    render: () => <TabBar />,
  },

  // A playlist tab, active, beside a query's: the playlist's handle carries the
  // `queue_music` icon, and never the ✱ (a playlist is always saved).
  "tab-bar/playlist": {
    width: 520,
    frame: "flex flex-col",
    setup: (stores) => {
      openLemonade(stores);
      openRoadTrip(stores);
    },
    render: () => <TabBar />,
  },

  // Three tabs to drag among: Lemonade, the Road Trip playlist, then a new
  // query, active.
  "tab-bar/reorder": {
    width: 520,
    frame: "flex flex-col",
    setup: (stores) => {
      openLemonade(stores);
      openRoadTrip(stores);
      stores.app.actions.newQueryTab();
    },
    render: () => <TabBar />,
  },

  // The explorer toggle hovered: its tooltip names it and shows the shortcut
  // that does the same, as keycaps. Tall enough to hold the tooltip below the
  // bar. (The hover is the test's.)
  "tab-bar/tooltip": {
    width: 320,
    height: 72,
    frame: "flex flex-col",
    setup: (stores) => {
      openLemonade(stores);
    },
    render: () => <TabBar />,
  },

  // ── The content area with no tab open ────────────────────────────────────
  // As narrow as a phone leaves it beside the explorer: each shortcut wraps
  // under its button's label.
  "no-tabs-page/narrow": {
    width: 180,
    height: 400,
    frame: "flex flex-col",
    render: () => <NoTabsPage />,
  },

  // ── Onboarding: a collection never scanned ───────────────────────────────
  // Before the scan: where the collection and its library live, the covers
  // choice and the button.
  "onboarding/welcome": {
    width: 560,
    height: 860,
    frame: "flex flex-col",
    setup: (stores) => onboarding(stores, null),
    render: () => <OnboardingPage collection={ONBOARDING_COLLECTION} />,
  },
  // A phone's width: the paths wrap, and the theme picker sits under its label.
  "onboarding/welcome-narrow": {
    width: 360,
    height: 960,
    frame: "flex flex-col",
    setup: (stores) => onboarding(stores, null),
    render: () => <OnboardingPage collection={ONBOARDING_COLLECTION} />,
  },
  // Most of the way through reading the files, with time left to estimate.
  "onboarding/scanning": {
    width: 560,
    height: 720,
    frame: "flex flex-col",
    setup: (stores) =>
      onboarding(stores, {
        state: "running",
        phase: "reading",
        done: 7654,
        total: 12345,
        covers: true,
        elapsedMs: 48_000,
        phaseElapsedMs: 45_000,
        files: 12345,
        newTracks: null,
        newAlbums: null,
        error: null,
      }),
    render: () => <OnboardingPage collection={ONBOARDING_COLLECTION} />,
  },
  "onboarding/done": {
    width: 560,
    height: 640,
    frame: "flex flex-col",
    setup: (stores) =>
      onboarding(stores, {
        state: "done",
        phase: "saving",
        done: 0,
        total: null,
        covers: true,
        elapsedMs: 118_000,
        phaseElapsedMs: 0,
        files: 12345,
        newTracks: 12345,
        newAlbums: 1104,
        error: null,
      }),
    render: () => <OnboardingPage collection={ONBOARDING_COLLECTION} />,
  },
  "onboarding/failed": {
    width: 560,
    height: 680,
    frame: "flex flex-col",
    setup: (stores) => {
      onboarding(stores, null);
      stores.app.store.setState((s) => {
        s.firstScan.error =
          'IO Error: Could not write file "/home/sam/Music/.radiocrate/radiocrate.db.wal": No space left on device';
      });
    },
    render: () => <OnboardingPage collection={ONBOARDING_COLLECTION} />,
  },

  // ── Settings ─────────────────────────────────────────────────────────────
  "settings/menu": {
    width: 240,
    // Tall enough to clear the menu's bottom edge (its last row is "Re-scan
    // collection"), so the snapshot isn't cropping the panel.
    height: 400,
    render: () => (
      <Menu defaultOpen width="180px" trigger={() => null}>
        <SettingsMenu />
      </Menu>
    ),
  },
  // The same menu with a re-scan in flight: the row disabled, its icon replaced
  // by the spinner, and the menu still up — which is what a click on it leaves
  // behind until the call comes back.
  "settings/menu-rescanning": {
    width: 240,
    height: 400,
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.rescanning = true;
      });
    },
    render: () => (
      <Menu defaultOpen width="180px" trigger={() => null}>
        <SettingsMenu />
      </Menu>
    ),
  },
  // The Logging page with logging on and a stretch of log: Stop logging, Copy
  // log and Clear log, and entries from several parts of the app, details
  // under their messages, under the date they were written.
  "settings/logging": {
    width: 720,
    height: 420,
    frame: "flex flex-col",
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.logging = true;
        s.logEntries = castDraft(LOG_FIXTURE);
      });
    },
    render: () => <LogPage />,
  },
  // Logging off, with nothing logged: Start logging alone in the toolbar, and
  // a line saying what to do.
  "settings/logging-off": {
    width: 720,
    height: 200,
    frame: "flex flex-col",
    render: () => <LogPage />,
  },
  // The "?" clicked: what logging is and how to read it, in a popover kept
  // inside the right edge. (The click is the test's.)
  "settings/logging-help": {
    width: 720,
    height: 680,
    frame: "flex flex-col",
    render: () => <LogPage />,
  },
  // The rebind dialog holding a chord another command already owns, so the
  // "currently bound to" warning shows too (⌘/Ctrl+S is "Record editor: Save
  // changes").
  "settings/keyboard-shortcuts/modal-assign": {
    render: () => (
      <CaptureDialog
        cmd="explorer.toggle"
        pending={{ mod: true, ctrl: false, shift: false, alt: false, key: "S" }}
        onAssign={() => {}}
        onUnbind={() => {}}
        onReset={() => {}}
        onCancel={() => {}}
      />
    ),
  },

  // ── The now-playing bar ──────────────────────────────────────────────────
  "now-playing/playing": {
    width: 1280,
    frame: "flex flex-col",
    setup: (stores) => seedPlayback(stores),
    render: () => <NowPlaying />,
  },
  // The album's cover at the far left, before the play button (the other
  // stories' track has none, so they show the placeholder in its place).
  "now-playing/cover": {
    width: 1280,
    frame: "flex flex-col",
    setup: (stores) => {
      seedPlayback(stores);
      stores.app.store.setState((s) => {
        if (s.currentTrack) s.currentTrack.cover = ATTACHMENT_IDS.cover;
      });
    },
    render: () => <NowPlaying />,
  },
  // The cover's menu, on an album with a cover: enlarge it, or hide covers
  // from the bar. (The right-click is the test's.)
  "now-playing/cover-menu": {
    width: 1280,
    height: 200,
    frame: "flex flex-col justify-end",
    setup: (stores) => {
      seedPlayback(stores);
      stores.app.store.setState((s) => {
        if (!s.currentTrack) return;
        s.currentTrack.cover = ATTACHMENT_IDS.cover;
        s.currentTrack.album = { id: "album-1", title: "Lemonade" };
      });
    },
    render: () => <NowPlaying />,
  },
  // The same menu on an album with no cover: find one instead.
  "now-playing/no-cover-menu": {
    width: 1280,
    height: 200,
    frame: "flex flex-col justify-end",
    setup: (stores) => {
      seedPlayback(stores);
      stores.app.store.setState((s) => {
        if (s.currentTrack) {
          s.currentTrack.album = { id: "album-1", title: "Lemonade" };
        }
      });
    },
    render: () => (
      <>
        <NowPlaying />
        <FindCoverModal />
      </>
    ),
  },
  // A track just started, waiting on its first bytes: the play button's
  // spinner ring, and the stretch of the timeline downloaded so far (shown
  // only while logging is on).
  "now-playing/loading": {
    width: 1280,
    frame: "flex flex-col",
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.logging = true;
      });
      seedPlayback(stores, { position: 0, loading: true, buffered: [[0, 40]] });
    },
    render: () => <NowPlaying />,
  },
  // A track whose file is missing: the reason in the timeline's place, and
  // the play button offering to retry.
  "now-playing/error": {
    width: 1280,
    frame: "flex flex-col",
    setup: (stores) =>
      seedPlayback(stores, {
        playing: false,
        position: 0,
        buffered: [],
        error: "File not found on disk",
      }),
    render: () => <NowPlaying />,
  },
  // The same menu with tracks queued, which adds "Clear queue".
  "now-playing/menu-queued": {
    width: 200,
    height: 150,
    setup: (stores) => {
      seedPlayback(stores);
      const { result, lineage } = lemonadeGridResult({
        trackIds: GRID_TRACK_IDS,
      });
      stores.app.actions.setResults(LEMONADE.id, result, lineage);
      stores.app.actions.queueRows(LEMONADE.id, [3], "last");
    },
    render: () => (
      <Menu defaultOpen width="170px" trigger={() => null}>
        <PlaybackActionsMenu />
      </Menu>
    ),
  },
  // Its overflow menu on its own. "Locate" is disabled: the seeded track is
  // deliberately left unlocated in the results (see `seedPlayback`).
  "now-playing/menu": {
    width: 200,
    height: 120,
    setup: (stores) => seedPlayback(stores),
    render: () => (
      <Menu defaultOpen width="170px" trigger={() => null}>
        <PlaybackActionsMenu />
      </Menu>
    ),
  },

  // ── The timeline manager ─────────────────────────────────────────────────
  // One track on its file, with an intro and an outro cropped off: both
  // markers in from the ends, the cropped audio drawn faint.
  "timeline/cropped": {
    setup: (stores) =>
      seedTimeline(stores, [
        timelineTrack("seeded-track", "7", "Uncatena", 52.4, 231.75),
      ]),
    render: () => <TimelineManager />,
  },
  // A file holding three songs. The second is selected, so its markers are
  // the ones that can be dragged; the third was cut out of it a moment ago
  // and isn't saved yet.
  "timeline/tracks": {
    setup: (stores) => {
      const saved = [
        timelineTrack("seeded-track", "7", "Uncatena", null, 96.2),
        timelineTrack("track-b", "7.1", "Signal", 96.2, null),
      ];
      seedTimeline(stores, saved, {
        selected: "track-b",
        position: 120,
        edited: [
          saved[0]!,
          { ...saved[1]!, end: 171.5 },
          {
            ...timelineTrack("track-c", "7.2", "New track", 171.5, null),
            added: true,
            copyOf: "track-b",
            splitFrom: "track-b",
          },
        ],
      });
    },
    render: () => <TimelineManager />,
  },
  // Three saved songs on a phone, which the test sizes the viewport for: the
  // dialog fills the screen, the markers' rows stack, and the tracks scroll
  // under them. The gesture tests work on this one too.
  "timeline/phone": {
    setup: (stores) => {
      const saved = [
        timelineTrack("seeded-track", "7", "Uncatena", null, 96.2),
        timelineTrack("track-b", "7.1", "Signal", 96.2, 171.5),
        timelineTrack("track-c", "7.2", "Kick Jump Twist", 171.5, null),
      ];
      seedTimeline(stores, saved, { selected: "track-b", position: 120 });
    },
    render: () => <TimelineManager />,
  },

  // ── The command palette ──────────────────────────────────────────────────
  // Filtered by a typed query, which also drops the non-matching commands.
  // Which commands are *available* comes from the store, so the story opens a
  // query tab with results the way the palette's `When` predicates expect.
  "command-palette/filtered": {
    setup: (stores) => {
      const id = openLemonade(stores);
      stores.app.actions.setResults(id, lemonadeGridResult().result);
      stores.commands.actions.togglePalette();
      stores.commands.actions.setPaletteQuery("tab");
    },
    render: () => <CommandPalette />,
  },

  // ── The global search ────────────────────────────────────────────────────
  // A search with something of every kind: a page of each under its heading,
  // the tracks' pager showing there are more, and the highlight on a track,
  // which shows the ‹ that taking it slides its actions out.
  "global-search/all": {
    setup: (stores) => seedGlobalSearch(stores, "all", 4, null),
    render: () => <GlobalSearch />,
  },
  // Artists alone, a longer page of them, with the first artist's row slid
  // aside to show its two actions, "Show albums" and "Show tracks".
  "global-search/artist-revealed": {
    setup: (stores) =>
      seedGlobalSearch(stores, "artist", 0, SEARCH_ARTISTS[0].id),
    render: () => <GlobalSearch />,
  },
  // Tracks alone, with the first track's row slid aside to show its two
  // actions, "Play" and "Queue".
  "global-search/track-revealed": {
    setup: (stores) =>
      seedGlobalSearch(stores, "track", 0, SEARCH_TRACKS[0].id),
    render: () => <GlobalSearch />,
  },
  // Tracks alone, searched with Querydown: the strategy toggle beside the
  // box, and the code editor in place of the plain search box.
  "global-search/querydown": {
    setup: (stores) =>
      seedGlobalSearch(stores, "track", 0, null, {
        querydown: 'title:"the" play_count:>3',
      }),
    render: () => <GlobalSearch />,
  },
  // Every kind, while a new search is under way: the spinner in the box, over
  // the last search's results.
  "global-search/loading": {
    setup: (stores) =>
      seedGlobalSearch(stores, "all", 0, null, { loading: true }),
    render: () => <GlobalSearch />,
  },

  // ── Client update + About ────────────────────────────────────────────────
  // The client-update bar in both of its notices: the dismissible "ready" one
  // over the persistent "stale" one.
  "update/banner": {
    width: 720,
    frame: "flex flex-col gap-2",
    render: () => (
      <>
        <UpdateBar notice="ready" onReload={() => {}} onDismiss={() => {}} />
        <UpdateBar notice="stale" onReload={() => {}} onDismiss={() => {}} />
      </>
    ),
  },
  // The failed-RPC bar: a first failure over one that has repeated, which
  // counts up instead of stacking.
  "error/banner": {
    width: 720,
    frame: "flex flex-col gap-2",
    render: () => (
      <>
        <RpcErrorBar
          notice={{
            method: "source.rename",
            message: "500 database is locked",
            count: 1,
          }}
          onDismiss={() => {}}
        />
        <RpcErrorBar
          notice={{
            method: "setting.set",
            message: "Failed to fetch",
            count: 3,
          }}
          onDismiss={() => {}}
        />
      </>
    ),
  },
  // The failed-RPC bar on a phone, given a message far longer than it has room
  // for: it stays a few lines tall, scrolls the rest, and keeps Dismiss in
  // reach.
  "error/banner-long": {
    width: 360,
    render: () => (
      <RpcErrorBar
        notice={{
          method: "dml",
          message: `500 ${"database is locked; ".repeat(60)}`,
          count: 1,
        }}
        onDismiss={() => {}}
      />
    ),
  },
  // The About dialog on a *mismatched* pair of build ids — the state it exists
  // to explain. Both ids are pinned here (the client's by prop, the server's by
  // `STUB_VERSION`) rather than read from `__BUILD_ID__`, so the baseline
  // doesn't churn with every commit.
  "about/modal": {
    render: () => (
      <AboutDialog
        clientBuildId="3c7ae10"
        version={STUB_VERSION}
        onCheck={() => {}}
        onReloadFresh={() => {}}
        onOpenLog={() => {}}
        onClose={() => {}}
      />
    ),
  },
  // A dialog with more in it than the viewport has room for (the spec shoots
  // it in a short one): capped to the viewport, its title row and footer on
  // screen, its body scrolling between them, shaded where there's more below.
  "modal/overflow": {
    render: () => (
      <Modal
        title="A long dialog"
        onClose={() => {}}
        width="420px"
        footer={
          <button
            type="button"
            className="control bg-accent text-panel rounded-md"
          >
            Confirm
          </button>
        }
      >
        <Lorem heading="Body" lines={14} />
      </Modal>
    ),
  },

  // ── The query toolbar ────────────────────────────────────────────────────
  // Saved query with nothing to undo, redo or save, no builder open: the
  // wrench, the section toggles (inactive), and "12 results" with Refresh at
  // the far right.
  "query-builder/collapsed": {
    width: 1280,
    setup: (stores) => {
      const id = openWithDefinition(stores, FILTER_DEF);
      stores.app.actions.setResults(id, emptyCountResult(12));
    },
    render: () => <QueryToolbar tabId={LEMONADE.id} />,
  },
  // The rows on screen overtaken by a change made on another device (live
  // updates): Refresh wears the accent dot.
  "query-builder/changed-elsewhere": {
    width: 460,
    setup: (stores) => {
      const id = openWithDefinition(stores, FILTER_DEF);
      stores.app.actions.setResults(id, emptyCountResult(12));
      stores.app.store.setState((s) => {
        const page = s.pages[id];
        if (page) page.changedElsewhere = true;
      });
    },
    render: () => <QueryToolbar tabId={LEMONADE.id} />,
  },
  // Filter section open on a query with a step to undo, one to redo, and a
  // failed save: the whole conditional group (separator, Undo, Redo, Save)
  // after the section toggles, the active split button with its ⋮, and the
  // builder line below it.
  "query-builder/filter-open": {
    width: 1280,
    setup: (stores) => {
      const id = openWithDefinition(stores, FILTER_DEF);
      stores.app.actions.setResults(id, emptyCountResult(12));
      stores.app.actions.toggleBuilderSection(id, "filter");
      undoableFailedSave(stores, id, FILTER_DEF);
    },
    render: () => <QueryToolbar tabId={LEMONADE.id} />,
  },
  // Compact (≤ 500px): the section buttons drop their labels.
  "query-builder/filter-open-narrow": {
    width: 460,
    setup: (stores) => {
      const id = openWithDefinition(stores, FILTER_DEF);
      stores.app.actions.setResults(id, emptyCountResult(12));
      stores.app.actions.toggleBuilderSection(id, "filter");
      undoableFailedSave(stores, id, FILTER_DEF);
    },
    render: () => <QueryToolbar tabId={LEMONADE.id} />,
  },
  // A syntax error in the open filter's own text: its input bordered in red
  // and the missing value's spot marked in it, the Filter toggle marked, and
  // the error strip under the builder with the line marked where the value is
  // missing. No "Show": it's on screen.
  "query-builder/filter-problem": {
    width: 1280,
    setup: (stores) => {
      const id = openWithDefinition(stores, {
        ...FILTER_DEF,
        filter: { ...FILTER_DEF.filter, custom: "jazz year:" },
      });
      stores.app.actions.setResults(id, emptyCountResult(12));
      stores.app.actions.toggleBuilderSection(id, "filter");
      showProblem(stores, id, {
        kind: "syntax",
        reason: "Unexpected end of input. Expected a value.",
        origin: { kind: "custom", section: "filter" },
        source: "jazz year:",
        range: { start: 10, end: 10 },
      });
    },
    render: () => <QueryToolbar tabId={LEMONADE.id} />,
  },
  // A problem in a collapsed filter preset: its row outlined in red, and the
  // strip offering "Show" to expand it, with the place the bracket opened and
  // the place it should have closed, and the compiler's hint.
  "query-builder/preset-problem": {
    width: 1280,
    setup: (stores) => {
      const id = openWithDefinition(stores, FILTER_DEF);
      stores.app.actions.setResults(id, emptyCountResult(12));
      stores.app.actions.toggleBuilderSection(id, "filter");
      const source = "rating.value:>=4 !++#tag{name:duplicate";
      showProblem(stores, id, {
        kind: "syntax",
        reason:
          "Unclosed `{`. Expected a matching `}` before the end of input.",
        hint: "Add a `}` where the group should end.",
        origin: { kind: "preset", id: VETTED_PRESET_ID, section: "filter" },
        source,
        range: { start: 24, end: 25 },
        notes: [
          {
            range: { start: source.length, end: source.length },
            message: "expected `}` here or earlier",
          },
        ],
      });
    },
    render: () => <QueryToolbar tabId={LEMONADE.id} />,
  },
  // A problem the compiler can't locate, with every builder closed: just the
  // strip, saying what's wrong — no section to mark, nothing to show. The base
  // table is the one thing it's handed apart from any section's text.
  "query-builder/compile-problem": {
    width: 1280,
    setup: (stores) => {
      const id = openWithDefinition(stores, FILTER_DEF);
      stores.app.actions.setResults(id, emptyCountResult(12));
      showProblem(stores, id, {
        kind: "compile",
        reason: "Base table `nope` does not exist.",
        origin: null,
        source: "",
        range: null,
      });
    },
    render: () => <QueryToolbar tabId={LEMONADE.id} />,
  },
  // A new query, never saved and not yet edited: of the conditional group,
  // just Save; no result count, since it hasn't run; and its filter builder
  // open, with the caret in the filter.
  "query-builder/new": {
    width: 1280,
    setup: (stores) => stores.app.actions.newQueryTab(),
    render: () => <ActiveQueryToolbar />,
  },
  // What a new query shows where its rows would be until it's touched: the
  // "Show all tracks" button.
  "query-page/new": {
    width: 640,
    height: 160,
    frame: "flex flex-col",
    setup: (stores) => {
      stores.app.actions.setSchemaJson(FIXTURE_SCHEMA_JSON);
      stores.app.actions.newQueryTab();
    },
    render: () => <ActiveNewQueryPrompt />,
  },
  // Full-Querydown mode: the three section toggles collapse into one
  // "Querydown" toggle (no ⋮ — there are no sections to configure) over the
  // whole-query editor.
  "query-builder/querydown": {
    width: 1280,
    setup: (stores) => {
      const id = openWithDefinition(stores, FULL_DEF);
      stores.app.actions.setResults(id, emptyCountResult(12));
      stores.app.actions.toggleFullEditor(id);
    },
    render: () => <QueryToolbar tabId={LEMONADE.id} />,
  },
  // A playlist's toolbar, its Sort section open on "Playlist order": the same
  // controls as a query's, with no Save, and the built-in preset's tab in the
  // builder line.
  "query-builder/playlist": {
    width: 1280,
    setup: (stores) => {
      const id = openRoadTrip(stores);
      stores.app.actions.setResults(id, emptyCountResult(12));
      stores.app.actions.toggleBuilderSection(id, "sort");
    },
    render: () => <QueryToolbar tabId={PLAYLIST_SOURCE.id} />,
  },
  // The wrench menu, with its Base submenu open (the test opens it): the
  // schema's tables as an exclusive choice over the "Full Querydown" escape
  // hatch.
  "query-builder/actions-menu": {
    width: 440,
    height: 300,
    setup: (stores) => {
      stores.app.actions.setSchemaJson(FIXTURE_SCHEMA_JSON);
      openWithDefinition(stores, FILTER_DEF);
    },
    render: () => (
      <Menu defaultOpen width="210px" trigger={() => null}>
        <PageActionsMenu tabId={LEMONADE.id} />
      </Menu>
    ),
  },
  // The Base submenu of a database with schemas beside the app's own: the
  // app's tables first, then a submenu for each other schema, named for it —
  // `lastfm`'s, opened by the test, has its `artist` named alone there. The
  // query is on `lastfm`'s `scrobble`, checked.
  "query-builder/base-schemas": {
    width: 720,
    height: 480,
    setup: (stores) => {
      stores.app.actions.setSchemaJson(FIXTURE_SCHEMAS_JSON);
      openWithDefinition(stores, { ...FILTER_DEF, base: "/lastfm/scrobble" });
    },
    render: () => (
      <Menu defaultOpen width="210px" trigger={() => null}>
        <PageActionsMenu tabId={LEMONADE.id} />
      </Menu>
    ),
  },
  // "Export results data" as it opens: all rows chosen, with some selected so
  // "Selected rows" is on offer too, and the columns folded away — all of
  // them checked.
  "export-data/modal": {
    render: () => (
      <ExportDataDialog
        {...EXPORT_DIALOG_HANDLERS}
        rows="all"
        selectedCount={3}
        columns={EXPORT_COLUMNS_ALL}
        canExport
        error={null}
      />
    ),
  },
  // Nothing selected, so no Rows field. One column left out — as the last
  // export with the same display preset left it — so the columns open
  // unfolded: one line per column, two formatted ones offering raw data, one
  // of them switched to it.
  "export-data/columns": {
    render: () => (
      <ExportDataDialog
        {...EXPORT_DIALOG_HANDLERS}
        rows="all"
        selectedCount={0}
        columns={EXPORT_COLUMNS}
        canExport
        error={null}
      />
    ),
  },

  // A playlist's sort options: "Playlist order" first, and checked — what a
  // playlist's sort starts as — over the query's own entries.
  "sort-options/playlist": {
    width: 280,
    height: 160,
    setup: openRoadTrip,
    render: () => <RoadTripSortOptions />,
  },

  // ── The builders, without the toolbar above them ─────────────────────────
  // Preset expanded, no unsaved edits: the inline editor (name + apply-by-
  // default + definition), no star/revert/save, and how many queries use it at
  // the heading's far right.
  "filter-builder/preset-expanded": {
    width: 1280,
    setup: expandedVettedPreset,
    render: () => <QueryBuilder tabId={LEMONADE.id} />,
  },
  // Narrow: the checkbox and Inline button wrap together under the name.
  "filter-builder/preset-expanded-narrow": {
    width: 380,
    setup: expandedVettedPreset,
    render: () => <QueryBuilder tabId={LEMONADE.id} />,
  },
  // The same preset after a write of a change to it failed: red ✱ plus revert
  // and save appear, and the checkbox (the change) is checked.
  "filter-builder/preset-save-failed": {
    width: 1280,
    setup: (stores) => {
      expandedVettedPreset(stores);
      // Straight into the store: through the actions, the editor's mounting
      // under StrictMode would send the write, and the stand-in backend accept it.
      stores.app.store.setState((s) => {
        const preset = s.presets.find((p) => p.id === VETTED_PRESET_ID)!;
        s.presetSaves[VETTED_PRESET_ID] = {
          saved: { ...preset },
          failed: true,
        };
        preset.isDefault = true;
      });
    },
    render: () => <QueryBuilder tabId={LEMONADE.id} />,
  },
  // A filter read as basic text: the strategy toggle shows `abc`, and the words
  // aren't highlighted as Querydown. Under it, an open filter preset in basic
  // text too, with the toggle beside its definition.
  "filter-builder/basic-text": {
    width: 720,
    setup: (stores) => {
      const id = openWithDefinition(stores, {
        ...FILTER_DEF,
        filter: {
          custom: `can't "stop" 1999`,
          presets: [BASIC_TEXT_PRESET_ID],
          strategy: "basic_text",
        },
      });
      stores.app.store.setState((s) => {
        s.presets.push({
          ...s.presets.find((p) => p.id === VETTED_PRESET_ID)!,
          id: BASIC_TEXT_PRESET_ID,
          name: "live recordings",
          definition: "live concert",
          filterStrategy: "basic_text",
        });
      });
      stores.app.actions.toggleBuilderSection(id, "filter");
      stores.app.actions.toggleExpandPreset(id, BASIC_TEXT_PRESET_ID);
    },
    render: () => <QueryBuilder tabId={LEMONADE.id} />,
  },
  // An empty Querydown filter: the Querydown toggle and the placeholder that
  // names the strategy. The test opens the toggle's menu over it.
  "filter-builder/strategy": {
    width: 480,
    height: 140,
    setup: (stores) => {
      const id = openWithDefinition(stores, {
        ...FILTER_DEF,
        filter: { custom: "", presets: [] },
      });
      stores.app.actions.toggleBuilderSection(id, "filter");
    },
    render: () => <QueryBuilder tabId={LEMONADE.id} />,
  },
  // Three presets, each on its own line under the custom input: two closed
  // ones, as wide as their headings, with Remove beside the name, and one open,
  // with Inline in its editor.
  "filter-builder/presets": {
    width: 1280,
    setup: (stores) => {
      seedManagedPresets(stores);
      const id = openWithDefinition(stores, {
        ...FILTER_DEF,
        filter: {
          custom: "jazz play_count:<100",
          presets: [
            VETTED_PRESET_ID,
            LOVED_PRESET_ID,
            "00000000-0000-0000-0000-0000000000b4",
          ],
        },
      });
      stores.app.store.setState((s) => {
        s.presets.push({
          ...s.presets.find((p) => p.id === VETTED_PRESET_ID)!,
          id: "00000000-0000-0000-0000-0000000000b4",
          name: "a much longer preset name",
          definition: "year:>=1990",
        });
      });
      stores.app.actions.toggleBuilderSection(id, "filter");
      stores.app.actions.toggleExpandPreset(id, LOVED_PRESET_ID);
    },
    render: () => <QueryBuilder tabId={LEMONADE.id} />,
  },
  // Two presets open at once.
  "filter-builder/presets-expanded": {
    width: 1280,
    setup: (stores) => {
      seedManagedPresets(stores);
      const id = openWithDefinition(stores, {
        ...FILTER_DEF,
        filter: {
          custom: "",
          presets: [VETTED_PRESET_ID, LOVED_PRESET_ID],
        },
      });
      stores.app.actions.toggleBuilderSection(id, "filter");
      stores.app.actions.toggleExpandPreset(id, VETTED_PRESET_ID);
      stores.app.actions.toggleExpandPreset(id, LOVED_PRESET_ID);
    },
    render: () => <QueryBuilder tabId={LEMONADE.id} />,
  },
  // "Add new": a blank preset in force before it's ever been saved, open with
  // discard and a save that waits for a name.
  "filter-builder/new-preset": {
    width: 1280,
    setup: (stores) => {
      const id = openWithDefinition(stores, FILTER_DEF);
      stores.app.actions.addNewPreset(id, "filter");
    },
    render: () => <QueryBuilder tabId={LEMONADE.id} />,
  },
  // A sort section holding one preset, closed.
  "sort-builder/preset": {
    width: 1280,
    setup: (stores) => {
      seedManagedPresets(stores);
      const id = openWithDefinition(stores, {
        ...FILTER_DEF,
        sort: { preset: "00000000-0000-0000-0000-0000000000b2" },
      });
      stores.app.actions.toggleBuilderSection(id, "sort");
    },
    render: () => <QueryBuilder tabId={LEMONADE.id} />,
  },
  // The filter section's options menu: the presets, then "Add new" and "Manage
  // presets".
  "section-options/filter": {
    width: 320,
    height: 280,
    setup: (stores) => {
      seedManagedPresets(stores);
      openWithDefinition(stores, FILTER_DEF);
    },
    render: () => <LemonadeFilterOptions />,
  },
  // A playlist's filter, applying a condition: "Remove these tracks" and "Keep
  // only these tracks" at the builder's foot.
  "filter-builder/playlist": {
    width: 1280,
    setup: (stores) =>
      openRoadTripOn(
        stores,
        {
          filter: { custom: "artist:queen", presets: [] },
          sort: { builtin: { preset: "playlist_order" } },
          display: { custom: "" },
        },
        "filter",
      ),
    render: () => <QueryBuilder tabId={PLAYLIST_SOURCE.id} />,
  },
  // A playlist's custom sort: "Commit this track order to playlist" under it.
  "sort-builder/playlist": {
    width: 1280,
    setup: (stores) =>
      openRoadTripOn(
        stores,
        {
          filter: { custom: "", presets: [] },
          sort: { custom: "\\\\year \\\\title" },
          display: { custom: "" },
        },
        "sort",
      ),
    render: () => <QueryBuilder tabId={PLAYLIST_SOURCE.id} />,
  },
  // Sort built-in: the Shuffle preset beside its Reshuffle button.
  "sort-builder/shuffle": {
    width: 1280,
    setup: (stores) => {
      const id = openWithDefinition(stores, SHUFFLE_DEF);
      stores.app.actions.toggleBuilderSection(id, "sort");
    },
    render: () => <QueryBuilder tabId={LEMONADE.id} />,
  },

  // Sort on one of the app's built-in presets: framed as a preset, marked
  // "Built-in" and "Default", with "Edit a copy" beside its name.
  "sort-builder/built-in": {
    width: 1280,
    setup: (stores) => {
      const id = openWithDefinition(stores, {
        base: "track",
        filter: { custom: "", presets: [] },
        sort: { preset: "builtin:track/sort/artist-album-year" },
        display: { custom: "" },
      });
      stores.app.actions.toggleBuilderSection(id, "sort");
    },
    render: () => <QueryBuilder tabId={LEMONADE.id} />,
  },
  // A built-in display preset, open: "Apply by default" and its definition,
  // read-only, with no name to change.
  "display-builder/built-in-open": {
    width: 1280,
    setup: (stores) => {
      const preset = "builtin:track/display/basic";
      const id = openWithDefinition(stores, {
        base: "track",
        filter: { custom: "", presets: [] },
        sort: { custom: "" },
        display: { preset },
      });
      stores.app.actions.toggleBuilderSection(id, "display");
      stores.app.actions.toggleExpandPreset(id, preset);
    },
    render: () => <QueryBuilder tabId={LEMONADE.id} />,
  },

  // ── The Data structure page ──────────────────────────────────────────────
  // As it first opens: "Tables" open on every table of the schema, each closed,
  // with its columns and rows counted, and the prelude closed below them.
  "data-structure/tables": dataStructure({ height: 420 }, []),
  // The tables as the user has arranged them: `track` and `album` dragged to
  // the top, the rest after them by name, and `role` hidden — listed faded,
  // under the pressed "Show hidden tables". "Reset arrangement" is beside it.
  "data-structure/tables-arranged": dataStructure(
    { height: 420 },
    [],
    (stores) => {
      seedTableSettings(stores, {
        track: { order: 1 },
        album: { order: 2 },
        role: { visible: false },
      });
      stores.app.actions.setShowHiddenTables(true);
    },
  ),
  // A database with schemas beside the app's own: each a folder after the
  // app's tables, `lastfm` open on its two, counted as the app's are — its
  // `artist` apart from the app's — and `metadata` closed.
  "data-structure/schemas": dataStructure(
    { height: 560 },
    [schemaItemId("lastfm")],
    undefined,
    FIXTURE_SCHEMAS_JSON,
  ),
  // A table of another schema, open: its columns, the one linking to the app's
  // tracks among them, and its query settings, which have no record picker —
  // the record editor never links to it.
  "data-structure/schema-table": dataStructure(
    { height: 840 },
    [
      ...tablePath("/lastfm/scrobble"),
      fieldsItemId("/lastfm/scrobble"),
      querySettingsItemId("/lastfm/scrobble"),
    ],
    undefined,
    FIXTURE_SCHEMAS_JSON,
  ),
  // A table's fields: its columns with their types and statistics, the tables
  // referring to it, and a contextual query — `disc_number` and the credits
  // hidden, listed faded under the pressed "Show hidden fields".
  "data-structure/fields": dataStructure(
    { height: 600 },
    TRACK_FIELDS,
    seedTrackFields,
  ),
  // Phone width: a field's statistics give way before its type does, and both
  // before its name.
  "data-structure/fields-narrow": dataStructure(
    { width: 360, height: 600 },
    TRACK_FIELDS,
    seedTrackFields,
  ),
  // A contextual query's field and a related-records field, each opened into
  // its query editor: the query's with all three sections, on its filter, and
  // its "Base table" and "?"; the related records' with only sorting and
  // display, and the ⋮ holding "Restore default".
  "data-structure/field-editors": dataStructure(
    { height: 680 },
    [
      ...TRACK_FIELDS,
      structureFieldId("track", { contextualQuery: FEATURED_QUERY.id }),
      structureFieldId("track", {
        multiLink: { relatedTableName: "play", fkColumnName: "track" },
      }),
    ],
    seedTrackFields,
  ),
  // A table's computed columns, among its fields: one of the app's own opened
  // into its expression, as the app has it — its ⋮ holding "Reset to default"
  // — another the user has written their own expression for, and a
  // column of the user's own, open too.
  "data-structure/computed-columns": dataStructure(
    { height: 760 },
    [
      ...TRACK_FIELDS,
      structureFieldId("track", { computedColumn: "last_play" }),
      structureFieldId("track", { computedColumn: "tag_count" }),
    ],
    (stores) =>
      seedComputedColumns(stores, [
        {
          schemaName: "main",
          tableName: "track",
          name: "year",
          expression: "album.year + 1",
        },
        TAGCOUNT_COLUMN,
      ]),
  ),
  // The same, with a saved query that shows `tag_count`: renaming the column
  // is reviewed, since the query is rewritten with it.
  "data-structure/computed-column-in-use": dataStructure(
    { height: 760 },
    [
      ...TRACK_FIELDS,
      structureFieldId("track", { computedColumn: "tag_count" }),
    ],
    (stores) => {
      seedComputedColumns(stores, [TAGCOUNT_COLUMN]);
      stores.app.store.setState((s) => {
        s.sources.data[0].definition = definitionToStored({
          ...emptyDefinition(),
          base: "track",
          display: { custom: "$title $tag_count" },
        });
      });
    },
  ),
  // A computed column whose expression doesn't fit the schema: the problem
  // under its editor, located.
  "data-structure/computed-column-problem": dataStructure(
    { height: 420 },
    [
      tableItemId("album"),
      fieldsItemId("album"),
      structureFieldId("album", { computedColumn: "decade" }),
    ],
    (stores) =>
      seedComputedColumns(stores, [
        {
          schemaName: "main",
          tableName: "album",
          name: "decade",
          expression: "yeer / 10 * 10",
        },
      ]),
  ),
  // A table's fields as the database gives them, for the test to act on: the
  // "Add field" menu (which it opens, and shoots), a contextual query being
  // added, a field's context menu hiding it.
  "data-structure/add-field": dataStructure({ height: 420 }, TRACK_FIELDS),
  // `track`'s fields as the user has arranged them: `file` first, and the rest
  // after it in the form's own order, the app's order set aside.
  "data-structure/fields-arranged": dataStructure(
    { height: 420 },
    TRACK_FIELDS,
    (stores) =>
      stores.app.store.setState((s) => {
        s.fieldMetadata.data = {
          track: {
            [fieldRefKey({ columnName: "file" })]: {
              visible: null,
              order: 0,
              display: null,
              sorting: null,
            },
          },
        };
      }),
  ),
  // A long way down a table's fields: the rows of everything they're within
  // stuck to the top of the page. (The scrolling is the test's.)
  "data-structure/sticky": dataStructure(
    { height: 300 },
    [
      ...TRACK_FIELDS,
      ...presetSectionPath("track", "filter"),
      tableItemId("album"),
      fieldsItemId("album"),
      // Something under them, to scroll them up over.
      tableItemId("track_tag"),
      fieldsItemId("track_tag"),
    ],
    seedTrackFields,
  ),
  // Two tables' query settings: `album` with only a (default) sort, `track`
  // with something in every section.
  "data-structure/presets": dataStructure(
    { height: 640 },
    PRESET_LISTS,
    seedManagedPresets,
  ),
  // "vetted" and "loved" open at once in the builders' inline editor, with an
  // edit to the first on its way to the backend: nothing to do about it, so no
  // ✱ on the row and no save in the editor.
  "data-structure/presets-expanded": dataStructure(
    { height: 640 },
    PRESET_LISTS,
    (stores) => {
      seedManagedPresets(stores);
      stores.app.actions.toggleManagedPreset(VETTED_PRESET_ID);
      stores.app.actions.toggleManagedPreset(LOVED_PRESET_ID);
      stores.app.actions.patchPreset(VETTED_PRESET_ID, {
        definition: "rating.value:>=4",
      });
    },
  ),
  // A new `track` filter being written at the top of its section, and a copy
  // of its "by artist" sort at the top of its own.
  "data-structure/presets-draft": dataStructure(
    { height: 640 },
    [],
    (stores) => {
      seedManagedPresets(stores);
      stores.app.actions.openPresetDraft("track", "filter");
      stores.app.actions.patchPreset(
        stores.app.store.getState().unsavedPresets[0].id,
        { name: "nineties", definition: "year:>=1990 year:<2000" },
      );
      stores.app.actions.duplicatePreset(BY_ARTIST_PRESET_ID);
    },
  ),
  // `track`'s text search opened into its editor, at the app's default —
  // "Reset to default" disabled — and the rest of its query settings closed:
  // its linked record comparison (built in too), and its record picker.
  "data-structure/text-search": dataStructure(
    { height: 520 },
    tableSettingPath("track", "defaultTextSearch"),
    (stores) => stores.app.actions.setStructureExpanded(["tables"], true),
  ),
  // `album`'s linked record comparison, customized to a column it hasn't got:
  // the problem under the editor, the column marked in it, and "Customized"
  // on its row.
  "data-structure/setting-problem": dataStructure(
    { height: 420 },
    tableSettingPath("album", "linkedRecordComparison"),
    (stores) =>
      seedTableSettings(stores, {
        album: { linkedRecordComparison: "titel:@x" },
      }),
  ),
  // `track`'s custom comparisons: the app's own `artist`, opened at the app's
  // condition, and one of the user's, opened too.
  "data-structure/custom-comparisons": dataStructure(
    { height: 560 },
    [
      ...comparisonPath("track", "artist"),
      comparisonItemId("track", "album_title"),
    ],
    (stores) =>
      seedCustomComparisons(stores, [
        {
          schemaName: "main",
          tableName: "track",
          name: "album_title",
          expression: "album.title:@x",
        },
      ]),
  ),
  // A comparison of the user's whose condition names a column its table
  // hasn't got: the problem under its editor.
  "data-structure/comparison-problem": dataStructure(
    { height: 420 },
    comparisonPath("album", "label"),
    (stores) =>
      seedCustomComparisons(stores, [
        {
          schemaName: "main",
          tableName: "album",
          name: "label",
          expression: "labl:@x",
        },
      ]),
  ),
  // `album`'s record picker opened into its editor, on its sorting, with a
  // display of the user's: "Customized" on its row.
  "data-structure/record-picker": dataStructure(
    { height: 420 },
    tableSettingPath("album", "recordPicker"),
    (stores) =>
      seedTableSettings(stores, {
        album: { recordPickerDisplay: "$title $year" },
      }),
  ),
  // The Querydown prelude's editor, holding a prelude the user wrote and
  // saved: Save disabled, there being nothing to save. (The test hovers its
  // "?" for the help story.)
  "data-structure/prelude": dataStructure(
    { height: 420 },
    [PRELUDE_ITEM],
    (stores) => {
      stores.app.actions.setStructureExpanded(["tables"], false);
      stores.app.actions.saveSetting("querydown_prelude", USER_PRELUDE);
    },
  ),
  // The prelude as it is for anyone who hasn't written one: empty, the app
  // having none of its own.
  "data-structure/prelude-empty": dataStructure(
    { height: 420 },
    [PRELUDE_ITEM],
    (stores) => stores.app.actions.setStructureExpanded(["tables"], false),
  ),
  // The prelude edited and not yet saved: the ✱ on Save.
  "data-structure/prelude-unsaved": dataStructure(
    { height: 420 },
    [PRELUDE_ITEM],
    (stores) => {
      stores.app.actions.setStructureExpanded(["tables"], false);
      stores.app.actions.editPrelude(USER_PRELUDE);
    },
  ),
  // The prelude holding a syntax error: the problem between the toolbar and
  // the editor — located, with the line marked — and Save disabled.
  "data-structure/prelude-problem": dataStructure(
    { height: 420 },
    [PRELUDE_ITEM],
    (stores) => {
      stores.app.actions.setStructureExpanded(["tables"], false);
      stores.app.actions.editPrelude(BROKEN_PRELUDE);
    },
  ),
  // What's the app's and what's the user's: `concert`, a table of the user's
  // own, wears no lock, and nor do its columns or its constraints; `artist`,
  // above it, wears one, and so do both of its constraints. (The user has
  // dragged the two to the top, or `concert` would be listed after the app's
  // tables.)
  "data-structure/own-table": dataStructure(
    { height: 520 },
    [
      tableItemId("artist"),
      constraintsItemId("artist"),
      tableItemId("concert"),
      fieldsItemId("concert"),
      constraintsItemId("concert"),
    ],
    (stores) =>
      seedTableSettings(stores, {
        artist: { order: 1 },
        concert: { order: 2 },
      }),
    FIXTURE_OWN_SCHEMA_JSON,
  ),
  // A column the user added to one of the app's tables: `mood`, the one field
  // of `track` without a lock.
  "data-structure/own-column": dataStructure(
    { height: 400 },
    TRACK_FIELDS,
    undefined,
    FIXTURE_OWN_SCHEMA_JSON,
  ),
  // The dialogs that change the structure. A new table needs only a name.
  "schema-dialog/new-table": schemaDialog({
    kind: "createTable",
    schema: "main",
  }),
  // A new column: its name, what it links to, its type, its default and
  // whether every record needs one.
  "schema-dialog/new-column": schemaDialog({
    kind: "addColumn",
    table: "concert",
  }),
  // The same, once the test chooses Attachment as its type: no link, default
  // or requirement to set, since Attachment is the link to app.attachment.
  "schema-dialog/new-column-attachment": schemaDialog(
    { kind: "addColumn", table: "concert" },
    OWN_SCHEMA_WITH_ATTACHMENTS_JSON,
  ),
  // A column that links to another table: its type is the key's, not its own
  // to choose.
  "schema-dialog/edit-column": schemaDialog({
    kind: "editColumn",
    table: "concert",
    column: "headliner",
  }),
  // A new constraint on one of the app's tables: only the user's own column
  // can be chosen, and the table's key isn't theirs to set.
  "schema-dialog/new-constraint": schemaDialog({
    kind: "addConstraint",
    table: "track",
  }),
  // The review of a removal that nothing stored refers to: it says so, in
  // one line, at once.
  "structure-change/nothing-affected": structureChange({
    change: {
      kind: "remove",
      target: { kind: "computedColumn", table: "track", name: "tag_count" },
    },
    operations: [
      {
        op: "dropComputedColumn",
        schemaName: "main",
        tableName: "track",
        name: "tag_count",
      },
    ],
    plan: plan({ change: removeTagCount(), lines: [] }, { checkedCount: 14 }),
  }),
  // A column's rename, which rewrites every kind of thing that names it.
  "structure-change/rename-updates": structureChange({
    change: RENAME_TITLE,
    operations: [
      {
        op: "renameColumn",
        schemaName: "main",
        tableName: "track",
        columnName: "title",
        newName: "name",
      },
    ],
    plan: plan(
      {
        change: RENAME_TITLE,
        lines: [
          updated(
            {
              id: `query:${LEMONADE.id}`,
              kind: "query",
              sourceId: LEMONADE.id,
              name: LEMONADE.name,
            },
            [
              ["filter", "title:love", "name:love"],
              ["sort", "\\title", "\\name"],
            ],
          ),
          updated(
            {
              id: "preset:loud",
              kind: "preset",
              presetId: "loud",
              name: "Loud",
              table: "track",
              section: "display",
            },
            [["display", "title artist", "name artist"]],
          ),
          updated(
            {
              id: "computed:track/headline",
              kind: "computed",
              table: "track",
              name: "headline",
              builtIn: false,
            },
            [["definition", "upper(title)", "upper(name)"]],
          ),
          updated(
            {
              id: "setting:track/defaultTextSearch",
              kind: "setting",
              table: "track",
              setting: "defaultTextSearch",
            },
            [["definition", "title:@x", "name:@x"]],
          ),
          updated({ id: "prelude", kind: "prelude" }, [
            ["definition", "@short = title%len < 6", "@short = name%len < 6"],
          ]),
        ],
      },
      { checkedCount: 23 },
    ),
  }),
  // A column's deletion that breaks things: a computed column, whose removal
  // is ticked, which in turn takes a query's use of it; a query left broken;
  // and what goes with the column, and what couldn't be checked.
  "structure-change/remove-broken": structureChange({
    change: REMOVE_MOOD,
    operations: [
      {
        op: "dropColumn",
        schemaName: "main",
        tableName: "track",
        columnName: "mood",
      },
    ],
    chosen: ["computed:track/vibe"],
    plan: plan(
      {
        change: REMOVE_MOOD,
        lines: [
          {
            ...broken(
              {
                id: "computed:track/vibe",
                kind: "computed",
                table: "track",
                name: "vibe",
                builtIn: false,
              },
              "Its definition can't do without the column `track.mood`.",
              "remove",
            ),
            chosen: true,
            child: {
              change: {
                kind: "remove",
                target: {
                  kind: "computedColumn",
                  table: "track",
                  name: "vibe",
                },
              },
              lines: [
                updated(
                  {
                    id: `query:${DEEP_CUTS.id}`,
                    kind: "query",
                    sourceId: DEEP_CUTS.id,
                    name: DEEP_CUTS.name,
                  },
                  [["display", "title vibe", "title"]],
                ),
              ],
            },
          },
          broken(
            {
              id: "query:moody",
              kind: "query",
              sourceId: "moody",
              name: "Moody",
            },
            "The condition `mood:sad` can't be taken out of `mood:sad | mood:blue` alone.",
            "delete",
          ),
        ],
      },
      {
        checkedCount: 23,
        goesWith: [
          {
            id: 'field:track/["mood"]',
            kind: "field",
            table: "track",
            field: { columnName: "mood" },
          },
        ],
        alreadyBroken: [
          {
            dependent: {
              id: "playlist:road",
              kind: "playlist",
              sourceId: "road",
              name: "Road Trip",
            },
            piece: "filter",
            reason: "There's no column `track.tempo`.",
            inPrelude: false,
          },
        ],
      },
    ),
  }),
  // A table's rename while the stored Querydown is checked.
  "structure-change/checking": structureChange({
    change: {
      kind: "rename",
      target: { kind: "table", table: "concert" },
      newName: "gig",
    },
    operations: [
      {
        op: "renameTable",
        schemaName: "main",
        tableName: "concert",
        newName: "gig",
      },
    ],
    status: "checking",
    plan: null,
  }),

  // Deleting "vetted", which a saved query and an open playlist both use.
  "data-structure/preset-delete": {
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.sources.data[0].definition = JSON.stringify(FILTER_DEF);
      });
      stores.app.actions.openTab(PLAYLIST_SOURCE);
      stores.app.actions.toggleFilterPreset(
        PLAYLIST_SOURCE.id,
        VETTED_PRESET_ID,
      );
      stores.app.actions.requestPresetDelete(VETTED_PRESET_ID);
    },
    render: () => <PresetDeleteModal />,
  },

  // ── The results grid ─────────────────────────────────────────────────────
  "results/basic": {
    width: 1280,
    height: 200,
    frame: "flex flex-col",
    setup: (stores) => {
      const id = openLemonade(stores);
      const { result, lineage } = lemonadeGridResult();
      stores.app.actions.setResults(id, result, lineage);
    },
    render: () => <QueryResults tabId={LEMONADE.id} />,
  },
  // Albums with their covers, as a column of an attachment field shows them
  // by default: a slot at the row's left, as tall as the row, the other
  // columns beside it. A square picture, a wide one, a PDF (a document
  // glyph), none (an empty box) and one gone missing (the missing glyph).
  "results/thumbnails-left": thumbnailsStory(DEFAULT_THUMBNAIL),
  // The same, `place:right`: the slot at the row's right edge.
  "results/thumbnails-right": thumbnailsStory({
    ...DEFAULT_THUMBNAIL,
    place: "right",
  }),
  // `place:inline size:32`, the column after the title: a cell among the
  // others, its line as tall as it.
  "results/thumbnails-inline": thumbnailsStory(
    { ...DEFAULT_THUMBNAIL, size: 32, place: "inline" },
    true,
  ),
  // `fit:cover size:48`: each picture fills its box, the wide one cropped.
  "results/thumbnails-cover": thumbnailsStory({
    ...DEFAULT_THUMBNAIL,
    size: 48,
    fit: "cover",
  }),
  // The same rows in multi-select mode: the floating toolbar over them, two
  // rows selected, and the first rows scrolled clear of the bar.
  "results/multi-select": {
    width: 1280,
    height: 200,
    frame: "flex flex-col",
    setup: (stores) => {
      const id = openLemonade(stores);
      const { result, lineage } = lemonadeGridResult({
        recordKeys: {
          track: ["track-1", "track-2", "track-3", "track-4", "track-5"],
          album: ["album-1", "album-1", "album-2", "album-2", "album-3"],
        },
      });
      stores.app.actions.setResults(id, result, lineage);
      stores.app.actions.setMultiSelect(id, true);
      stores.app.actions.clickRow(id, 1, { shift: false, ctrl: false });
      stores.app.actions.clickRow(id, 3, { shift: false, ctrl: false });
    },
    render: () => <QueryResults tabId={LEMONADE.id} />,
  },
  // Multi-select's range mode: the toggle on, a range grown from row 1 (its
  // origin, marked down its left edge) to row 3, and the select-all checkbox
  // partly filled.
  "results/multi-select-range": {
    width: 1280,
    height: 200,
    frame: "flex flex-col",
    setup: (stores) => {
      const id = openLemonade(stores);
      const { result, lineage } = lemonadeGridResult({
        recordKeys: {
          track: ["track-1", "track-2", "track-3", "track-4", "track-5"],
          album: ["album-1", "album-1", "album-2", "album-2", "album-3"],
        },
      });
      stores.app.actions.setResults(id, result, lineage);
      stores.app.actions.setMultiSelect(id, true);
      stores.app.actions.clickRow(id, 1, { shift: false, ctrl: false });
      stores.app.actions.setRangeSelect(id, true);
      stores.app.actions.clickRow(id, 3, { shift: false, ctrl: false });
    },
    render: () => <QueryResults tabId={LEMONADE.id} />,
  },
  // The playing row, ringed by its blue rectangle — seeded on row 1 so the rows
  // around it show the ring is a frame around one row, not a divider.
  "results/playing-row": {
    width: 1280,
    height: 200,
    frame: "flex flex-col",
    setup: (stores) => {
      const id = openLemonade(stores);
      const { result, lineage } = lemonadeGridResult();
      stores.app.actions.setResults(id, result, lineage);
      stores.app.actions.seedNowPlaying(
        {
          sourceTabId: id,
          id: "seeded-track",
          rowIndex: 1,
          title: "Uncatena",
          artists: ["Sylvan Esso", "Nick Sanborn"],
          cover: null,
        },
        {
          ...IDLE_PLAYBACK,
          playing: true,
          position: 74,
          duration: 255,
          hasNext: true,
        },
      );
    },
    render: () => <QueryResults tabId={LEMONADE.id} />,
  },
  // The same playing row on a stage too short for all five rows, so the grid
  // shows its scrollbar: the ring stays full-width and the thumb rides over it,
  // rather than the ring pulling in and clipping the row's last column.
  "results/playing-row-scrollbar": {
    width: 1280,
    height: 110,
    frame: "flex flex-col",
    setup: (stores) => {
      const id = openLemonade(stores);
      const { result, lineage } = lemonadeGridResult();
      stores.app.actions.setResults(id, result, lineage);
      stores.app.actions.seedNowPlaying(
        {
          sourceTabId: id,
          id: "seeded-track",
          rowIndex: 1,
          title: "Uncatena",
          artists: ["Sylvan Esso", "Nick Sanborn"],
          cover: null,
        },
        {
          ...IDLE_PLAYBACK,
          playing: true,
          position: 74,
          duration: 255,
          hasNext: true,
        },
      );
    },
    render: () => <QueryResults tabId={LEMONADE.id} />,
  },
  // Queued tracks' rows, dashed where the playing row is solid, each with a
  // badge giving its place in the queue: row 3 queued first, then row 0,
  // whose badge sits inside its ring for want of a row above. Row 3 is
  // selected too, and row 2 is playing.
  "results/queued-rows": {
    width: 1280,
    height: 200,
    frame: "flex flex-col",
    setup: (stores) => {
      const id = openLemonade(stores);
      const { result, lineage } = lemonadeGridResult({
        trackIds: GRID_TRACK_IDS,
      });
      stores.app.actions.setResults(id, result, lineage);
      stores.app.actions.seedNowPlaying(
        {
          sourceTabId: id,
          id: "t3",
          rowIndex: 2,
          title: "Uncatena",
          artists: ["Sylvan Esso", "Nick Sanborn"],
          cover: null,
        },
        {
          ...IDLE_PLAYBACK,
          playing: true,
          position: 74,
          duration: 255,
          hasNext: true,
        },
      );
      stores.app.actions.queueRows(id, [3], "last");
      stores.app.actions.queueRows(id, [0], "last");
      stores.app.actions.clickRow(id, 3, { shift: false, ctrl: false });
    },
    render: () => <QueryResults tabId={LEMONADE.id} />,
  },
  // One queued track: its ring, but no badge, since there's no order to give.
  "results/queued-row": {
    width: 1280,
    height: 200,
    frame: "flex flex-col",
    setup: (stores) => {
      const id = openLemonade(stores);
      const { result, lineage } = lemonadeGridResult({
        trackIds: GRID_TRACK_IDS,
      });
      stores.app.actions.setResults(id, result, lineage);
      stores.app.actions.queueRows(id, [1], "last");
    },
    render: () => <QueryResults tabId={LEMONADE.id} />,
  },
  // A playlist's row being dragged to another place among its rows: the row
  // in hand stays selected where it is, and the drop line marks the gap
  // between the first two rows, where it would land. No pointer has moved, so
  // the "1 track" chip sits at the stage's top-left corner.
  "results/playlist-drop": {
    width: 1280,
    height: 200,
    frame: "flex flex-col",
    setup: (stores) => {
      const id = openRoadTrip(stores);
      const entryIds = ["e1", "e2", "e3", "e4", "e5"];
      const { result } = lemonadeGridResult({ entryIds });
      stores.app.actions.setResults(id, result, { records: [] });
      stores.app.actions.clickRow(id, 3, { shift: false, ctrl: false });
      stores.app.store.setState((s) => {
        s.rowDrag = {
          fromTabId: id,
          trackIds: [],
          entryIds: ["e4"],
          over: null,
          gap: 1,
        };
      });
    },
    render: () => <QueryResults tabId={PLAYLIST_SOURCE.id} />,
  },
  // Two selected rows of five, all identifying a track, for a test to swipe:
  // both come away together, over the band that names what letting go will do.
  "results/row-swipe": {
    width: 800,
    height: 200,
    frame: "flex flex-col",
    setup: (stores) => {
      const id = openLemonade(stores);
      const recordKeys = { track: ["t1", "t2", "t3", "t4", "t5"] };
      const { result, lineage } = lemonadeGridResult({ recordKeys });
      stores.app.actions.setResults(id, result, lineage);
      stores.app.actions.clickRow(id, 1, { shift: false, ctrl: false });
      stores.app.actions.clickRow(id, 2, { shift: false, ctrl: true });
    },
    render: () => <QueryResults tabId={LEMONADE.id} />,
  },
  // The same, with a track on every row, for a test to swipe right: the band
  // opens at the left, naming the queue.
  "results/row-swipe-right": {
    width: 800,
    height: 200,
    frame: "flex flex-col",
    setup: (stores) => {
      const id = openLemonade(stores);
      const { result, lineage } = lemonadeGridResult({
        trackIds: GRID_TRACK_IDS,
      });
      stores.app.actions.setResults(id, result, lineage);
      stores.app.actions.clickRow(id, 1, { shift: false, ctrl: false });
      stores.app.actions.clickRow(id, 2, { shift: false, ctrl: true });
    },
    render: () => <QueryResults tabId={LEMONADE.id} />,
  },
  // The rows for a test to pull down from the top, opening the gap the spinner
  // sits in.
  "results/pull-refresh": {
    width: 800,
    height: 200,
    frame: "flex flex-col",
    setup: (stores) => {
      const id = openLemonade(stores);
      const { result, lineage } = lemonadeGridResult();
      stores.app.actions.setResults(id, result, lineage);
    },
    render: () => <QueryResults tabId={LEMONADE.id} />,
  },
  // A row's context menu: the actions offered on the records the row carries,
  // custom then common, each naming its table; the submenus leading on to
  // related records; and the entry that turns multi-select mode on.
  "result-row/context-menu": rowActionsMenu(),
  // A row's context menu on a playlist's page, on a track alone: its actions
  // under their bare names (never the playlist entry's own), then "Remove from
  // playlist" before the track's "Artists" and "Album".
  "result-row/playlist-context-menu": rowActionsMenu({
    records: [trackRecord(1)],
    playlist: true,
  }),
  // A row's context menu while other tracks are queued, its own among them:
  // "Queue next", "Queue after 2 queued tracks", "Remove from queue". The
  // row's track is the grid's first, which is what the queue holds.
  "result-row/queue-context-menu": rowActionsMenu({
    records: [
      idRecord("track", GRID_TRACK_IDS[0]),
      idRecord("album", "album-1"),
    ],
    queued: [1, 0, 2],
  }),
  // A track's "Artists" submenu, opened out: the two credited on the fixture's
  // third track, lead first.
  "result-row/artists-submenu": rowActionsMenu({
    records: [trackRecord(3)],
  }),
  // The same submenu while its credits are still loading.
  "result-row/artists-submenu-loading": rowActionsMenu({
    records: [trackRecord(3)],
    lookupDelay: 60_000,
  }),
  // One artist in it, opened out: the entries an artist's own row offers.
  "result-row/artist-submenu": rowActionsMenu({ records: [trackRecord(3)] }),
  // A track's "Album" submenu, opened out: the entries an album's own row
  // offers, for the album the track is on.
  "result-row/album-submenu": rowActionsMenu({ records: [trackRecord(3)] }),
  // An artist row's own context menu.
  "result-row/artist-context-menu": rowActionsMenu({
    records: [idRecord("artist", "artist-1")],
  }),
  // The "Rate…" dialog on two tracks: one button per record of the `rating`
  // table, lowest value first.
  // "Find cover art…" on four albums, as it opens: where to look, both
  // checked, over the albums it's on.
  "find-cover/choosing": {
    setup: (stores) => seedCoverSearch(stores, "choosing", []),
    render: () => <FindCoverModal />,
  },
  // "Re-fetch covers" checked: the albums that have a cover are on the list
  // too, each showing the one it has.
  "find-cover/refetch": {
    setup: (stores) =>
      seedCoverSearch(
        stores,
        "choosing",
        [{ current: COVER_ROWS.cover.id }, {}, { current: COVER_ROWS.wide.id }],
        true,
      ),
    render: () => <FindCoverModal />,
  },
  // Every album already has a cover, and "Re-fetch covers" isn't checked:
  // nothing to search, so Search is grayed out.
  "find-cover/all-covered": {
    setup: (stores) =>
      seedCoverSearch(
        stores,
        "choosing",
        [0, 1, 2, 3].map(() => ({ current: COVER_ROWS.cover.id })),
      ),
    render: () => <FindCoverModal />,
  },
  // Partway: one album's cover found in its folder, the next being searched.
  "find-cover/searching": {
    setup: (stores) =>
      seedCoverSearch(stores, "searching", [
        { status: "found", cover: COVER_ROWS.cover, source: "folder" },
        { status: "searching" },
      ]),
    render: () => <FindCoverModal />,
  },
  // Done: every way an album's search can end.
  "find-cover/done": {
    setup: (stores) =>
      seedCoverSearch(stores, "done", [
        { status: "found", cover: COVER_ROWS.cover, source: "folder" },
        { status: "found", cover: COVER_ROWS.wide, source: "trackMetadata" },
        { status: "notFound" },
        { status: "failed", error: "no album 4" },
      ]),
    render: () => <FindCoverModal />,
  },
  "rate/modal": {
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.ratings = { status: "ready", data: castDraft(RATINGS_FIXTURE) };
        s.pendingRate = {
          tabId: LEMONADE.id,
          records: castDraft([trackRecord(1), trackRecord(2)]),
        };
      });
    },
    render: () => <RateModal />,
  },
  // The same dialog before the ratings query has come back — what the first
  // "Rate…" of a session shows.
  "rate/modal-loading": {
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.ratings.status = "loading";
        s.pendingRate = {
          tabId: LEMONADE.id,
          records: castDraft([trackRecord(1)]),
        };
      });
    },
    render: () => <RateModal />,
  },
  // "Add to playlist…" for three tracks: the sources tree with only its
  // playlists. "Favorites" is open and holds a nested, open "Road trip"; the
  // closed "Parties" holds one more. The query Lemonade, and both "Archive"
  // (empty) and "Queries" (only a query in it), are left out.
  "add-to-playlist/modal": {
    setup: (stores) => {
      const [lemonade, deepCuts] = SOURCES_FIXTURE;
      const playlist = (n: number, name: string, parent: string | null) => ({
        ...PLAYLIST_SOURCE,
        id: `00000000-0000-0000-0000-00000000000${n}`,
        playlistId: `00000000-0000-0000-0000-0000000000d${n}`,
        name,
        parent,
        position: n,
      });
      stores.app.store.setState((s) => {
        s.folders.data = [
          { id: FAVORITES, name: "Favorites", parent: null, position: 0 },
          { id: ROAD_TRIP, name: "Road trip", parent: FAVORITES, position: 1 },
          { id: ARCHIVE, name: "Archive", parent: null, position: 2 },
          { id: QUERIES, name: "Queries", parent: null, position: 3 },
          { id: PARTIES, name: "Parties", parent: null, position: 4 },
        ];
        s.sources.data = [
          { ...lemonade, parent: FAVORITES, position: 0 },
          playlist(4, "Coast drive", ROAD_TRIP),
          playlist(5, "Desert night", ROAD_TRIP),
          playlist(6, "Sunday morning", FAVORITES),
          { ...deepCuts, parent: QUERIES, position: 0 },
          playlist(7, "Birthday", PARTIES),
          playlist(8, "Late night", null),
        ];
      });
      stores.app.actions.toggleFolderExpanded(FAVORITES);
      stores.app.actions.toggleFolderExpanded(ROAD_TRIP);
      stores.app.store.setState((s) => {
        s.pendingAddToPlaylist = {
          fromTabId: lemonade.id,
          trackIds: ["t1", "t2", "t3"],
        };
      });
    },
    render: () => <AddToPlaylistModal />,
  },

  // "Delete album…" with its tracks chosen to go too: a choice that's made, the
  // records that then go without one (checked, and not to be changed), and the
  // orphans left unchosen.
  "record-delete/album": {
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.recordDelete = {
          tabId: LEMONADE.id,
          table: "album",
          count: 1,
          choices: {
            referencing: { "track.album>album": true },
            orphans: {},
          },
          deleteAudioFiles: true,
          deleteFolders: false,
          leftoverFolders: [],
          canIgnore: true,
          ignore: false,
          ignoreReason: "",
          summary: {
            table: "album",
            found: 1,
            items: [
              planItem("referencing", "track.album", "album", 9),
              planItem(
                "referencing",
                "credit.track",
                "track",
                10,
                true,
                TRACKS,
              ),
              planItem("referencing", "play.track", "track", 594, true, TRACKS),
              planItem("orphans", "track.file", "file", 9, true, TRACKS),
              planItem("orphans", "credit.artist", "artist", 2, true, CREDITS),
            ],
            blocked: [],
            deleteCount: 614,
            deletedByTable: {
              album: 1,
              track: 9,
              credit: 10,
              play: 594,
            },
            updateCount: 0,
          },
          status: "ready",
          error: null,
        };
      });
    },
    render: () => <RecordDeleteModal />,
  },

  // "Delete album…" with "Ignore this album in the future" checked, and a
  // reason given: the option comes after the lines, being about the album
  // itself.
  "record-delete/album-ignored": {
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.recordDelete = {
          tabId: LEMONADE.id,
          table: "album",
          count: 1,
          choices: {
            referencing: { "track.album>album": true },
            orphans: {},
          },
          deleteAudioFiles: true,
          deleteFolders: false,
          leftoverFolders: [],
          canIgnore: true,
          ignore: true,
          ignoreReason: "Too slick. The demos were better.",
          summary: {
            table: "album",
            found: 1,
            items: [
              planItem("referencing", "track.album", "album", 9),
              planItem(
                "referencing",
                "credit.track",
                "track",
                10,
                true,
                TRACKS,
              ),
              planItem("referencing", "play.track", "track", 594, true, TRACKS),
              planItem("orphans", "track.file", "file", 9, false, TRACKS),
            ],
            blocked: [],
            deleteCount: 614,
            deletedByTable: { album: 1, track: 9, credit: 10, play: 594 },
            updateCount: 0,
          },
          status: "ready",
          error: null,
        };
      });
    },
    render: () => <RecordDeleteModal />,
  },

  // "Delete album…" with its tracks and their files chosen to go, which would
  // leave the album's folder holding only its cover art and rip files: the
  // dialog offers to delete the audio, and the rest of the folder with it.
  "record-delete/album-with-folder": {
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.recordDelete = {
          tabId: LEMONADE.id,
          table: "album",
          count: 1,
          choices: {
            referencing: { "track.album>album": true },
            orphans: { "track.file>file": true },
          },
          deleteAudioFiles: true,
          deleteFolders: true,
          leftoverFolders: [
            {
              path: "./Beyoncé - Lemonade",
              files: [
                "cover.jpg",
                "Lemonade.cue",
                "Lemonade.log",
                "Scans/back.jpg",
                "Scans/booklet-01.jpg",
              ],
              fileCount: 5,
            },
          ],
          canIgnore: true,
          ignore: false,
          ignoreReason: "",
          summary: {
            table: "album",
            found: 1,
            items: [
              planItem("referencing", "track.album", "album", 12, true),
              planItem(
                "referencing",
                "credit.track",
                "track",
                14,
                true,
                TRACKS,
              ),
              planItem("referencing", "play.track", "track", 230, true, TRACKS),
              {
                ...planItem("orphans", "track.file", "file", 12, false, TRACKS),
                checked: true,
              },
            ],
            blocked: [],
            deleteCount: 269,
            deletedByTable: {
              album: 1,
              track: 12,
              credit: 14,
              play: 230,
              file: 12,
            },
            updateCount: 0,
          },
          status: "ready",
          error: null,
        };
      });
    },
    render: () => <RecordDeleteModal />,
  },

  // "Delete 9 tracks…", all of an album's, with its files and the album left
  // behind chosen to go too: the audio files' option sits under the line
  // deleting the file records, and the ignore option, checked with a reason,
  // under the line deleting the album.
  "record-delete/tracks-leaving-album": {
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.recordDelete = {
          tabId: LEMONADE.id,
          table: "track",
          count: 9,
          choices: {
            referencing: {},
            orphans: { "track.file>file": true, "track.album>album": true },
          },
          deleteAudioFiles: true,
          deleteFolders: false,
          leftoverFolders: [],
          canIgnore: true,
          ignore: true,
          ignoreReason: "Not for me.",
          summary: {
            table: "track",
            found: 9,
            items: [
              planItem("referencing", "credit.track", "track", 10, true),
              {
                ...planItem("orphans", "track.file", "file", 9),
                checked: true,
              },
              {
                ...planItem("orphans", "track.album", "album", 1),
                checked: true,
              },
            ],
            blocked: [],
            deleteCount: 29,
            deletedByTable: { track: 9, credit: 10, file: 9, album: 1 },
            updateCount: 0,
          },
          status: "ready",
          error: null,
        };
      });
    },
    render: () => <RecordDeleteModal />,
  },

  // "Delete track…" with its file chosen to go too, so the dialog offers to
  // delete the audio file from disk, checked as it is to begin with.
  "record-delete/track-with-file": {
    setup: (stores) => {
      stores.app.store.setState((s) => {
        s.recordDelete = {
          tabId: LEMONADE.id,
          table: "track",
          count: 1,
          choices: {
            referencing: {},
            orphans: { "track.file>file": true },
          },
          deleteAudioFiles: true,
          deleteFolders: false,
          leftoverFolders: [],
          canIgnore: true,
          ignore: false,
          ignoreReason: "",
          summary: {
            table: "track",
            found: 1,
            items: [
              planItem("referencing", "credit.track", "track", 2, true),
              planItem("referencing", "play.track", "track", 12, true),
              {
                ...planItem("orphans", "track.file", "file", 1),
                checked: true,
              },
              planItem("orphans", "credit.artist", "artist", 1, false, CREDITS),
            ],
            blocked: [],
            deleteCount: 16,
            deletedByTable: { track: 1, credit: 2, play: 12, file: 1 },
            updateCount: 0,
          },
          status: "ready",
          error: null,
        };
      });
    },
    render: () => <RecordDeleteModal />,
  },

  // ── The record editor ────────────────────────────────────────────────────
  // As the form lands: every field of `track`, values and counts loaded,
  // everything collapsed.
  "record-editor/items-collapsed": recordEditor([1]),
  // …and opened out (the test does the opening): a long text field expanded
  // below its label, a multi-record field listing its records, and one of those
  // expanded into its own form.
  "record-editor/items-expanded": recordEditor([3]),
  // Mid-edit: an edited field and a record being created under `play`, each
  // starred. On track 5, whose title is short — track 3's is the long one the
  // expansion story is about, and this story wants a plain single-line edit.
  "record-editor/modified": recordEditor([5]),
  // A save the database refused: what it said, above a form still holding the
  // change it couldn't write.
  "record-editor/save-error": recordEditor(
    [1],
    'Duplicate key "title: Sorry" violates unique constraint.',
  ),
  // Two records at once: the fields they agree on (`disc_number`) editable as
  // ever, the ones they don't showing how many values they hold between them —
  // openable, though nothing here opens them — instead of one value, the
  // `credit` count they happen to share drawn as one bubble, and the `play` and
  // `track_tag` counts they don't drawn as the range between two.
  "record-editor/bulk": recordEditor([3, 5]),
  // …and a multi-record field opened out on those same two tracks (the test
  // does the opening). Both are credited to Beyoncé at order 1, which is one
  // row standing for two records — the (2) beside it — over the one credit each
  // track holds alone.
  "record-editor/bulk-expanded": recordEditor([3, 5]),
  // Three records at once, with two of the fields they disagree on opened out
  // (the test does the opening): every value they hold, commonest first, with
  // how many records hold it and the paint roller that gives it to the rest.
  // `title` is three values of its own; `rating` is a link, so its values are
  // the records they point at — two tracks rated 4 and one rated 3.5 — and one
  // of those is opened into its own form, the way a field they agreed on would
  // open into the single record it points at.
  "record-editor/varied-expanded": recordEditor([1, 2, 3]),
  // …and those values edited where they stand (the test does the opening and
  // the editing): `title`'s long value expanded below its row, wrapped and
  // keeping its linebreak, and "Hold Up" in an open editor — an edit to the
  // one record holding it.
  "record-editor/varied-editing": recordEditor([1, 2, 3]),
  // …and find and replace open on `title` (the test does the opening and the
  // typing): the panel between the row and its values, and each value
  // previewing what Replace would make of it — "you" highlighted in the two
  // that hold it, over what they'd become, and "Hold Up" alone, unchanged.
  "record-editor/find-replace": recordEditor([1, 2, 3]),
  // A value in edit mode with autocomplete on (the test does the opening): the
  // chevron in its box, and the titles `track` holds below it.
  "record-editor/autocomplete": recordEditor([5]),
  // The same list with enough values to page through, on its text box alone.
  "value-autocomplete/paged": {
    width: 340,
    height: 420,
    frame: "flex items-start",
    render: () => <PagedAutocomplete />,
  },
  // A contextual query on tracks, opened out with its editor showing (the test
  // does the opening): the query's label in its own color, the count of what it
  // found, the editor's toolbar over its filter, and the record it found.
  "record-editor/contextual-query": withContextualQueries(recordEditor([3]), [
    FEATURED_QUERY,
  ]),
  // A contextual query that groups what it finds, opened out (the test does the
  // opening): a row for each group, with what the query displays for it and
  // nothing to open it into.
  "record-editor/contextual-query-grouped": withContextualQueries(
    recordEditor([3]),
    [CREDITS_BY_ARTIST_QUERY],
  ),
  // A contextual query being added (the test does the adding): the new field at
  // the bottom, its default name selected to be typed over, and the Base
  // selector beside it with no table chosen.
  "record-editor/provisional-query": withContextualQueries(
    recordEditor([5]),
    [],
  ),
  // A computed column's expression being edited (the test opens the editor
  // from the field's menu): one of the app's own, so its ⋮ offers "Reset to
  // default", with nothing yet to reset.
  "record-editor/computed-expression": recordEditor([1]),
  // Computed columns of the user's own, beside the app's: one with a value, one
  // whose expression doesn't fit the schema — which says so in place of a
  // value — and one with no expression yet, offering its pencil.
  "record-editor/computed-columns": withComputedColumns(recordEditor([1]), [
    TAGCOUNT_COLUMN,
    {
      schemaName: "main",
      tableName: "track",
      name: "label",
      expression: "album.label",
    },
    {
      schemaName: "main",
      tableName: "track",
      name: "unwritten",
      expression: "",
    },
  ]),
  // A computed column being added (the test does the adding): the new field at
  // the bottom, its default name selected to be typed over.
  "record-editor/provisional-computed": recordEditor([5]),
  // The user's own arrangement of `track`: `title` moved up to the top, and
  // `disc_number` and the credits hidden but on show, their labels dimmed.
  "record-editor/fields-customized": withFieldMetadata(recordEditor([1]), [
    [{ columnName: "id" }, { ...defaultFieldMetadata(), order: 2 }],
    [{ columnName: "title" }, { ...defaultFieldMetadata(), order: 1 }],
    [
      { columnName: "disc_number" },
      { ...defaultFieldMetadata(), visible: false },
    ],
    [
      { multiLink: { relatedTableName: "credit", fkColumnName: "track" } },
      { ...defaultFieldMetadata(), visible: false },
    ],
  ]),
  // The query behind a scalar linked record's embedded record, being edited
  // (the test opens the editor from the field's menu): its display alone.
  "record-editor/embed-display": recordEditor([1]),
  // A multi-record field's query being edited, on its sorting, above the
  // records it's about.
  "record-editor/embed-sorting": recordEditor([3]),
  // A problem in that Querydown, which the editor says under it.
  "record-editor/embed-problem": recordEditor([1]),
  // `title` being dragged (the test does the dragging): dimmed where it is, its
  // chip following the pointer, and the drop line in the gap it would land in.
  "record-editor/field-drag": recordEditor([1]),
  // A track's entries in playlists, in the `app` schema, opened out (the test
  // does the opening): each by its playlist's name, and one expanded into its
  // own form — its playlist embedded, named by its source, and its position.
  "record-editor/playlist-tracks": recordEditor(
    [1],
    undefined,
    FIXTURE_APP_SCHEMA_JSON,
  ),
  // ── Attachment fields (spec §4.2) ─────────────────────────────────────────
  // An album's `cover`, in each of its states: holding nothing, with its
  // Upload… button…
  "attachment-field/empty": attachmentEditor([3]),
  // …an upload under way (the test chooses the content), stopped at 42%…
  "attachment-field/uploading": attachmentEditor([3], () => holdUploads(0.42)),
  // …an upload refused for its size (the test chooses the content)…
  "attachment-field/upload-failed": attachmentEditor([3], () =>
    refuseUploads("Too large to upload: the server takes up to 100 MB"),
  ),
  // …a picture, with its type, size and the dimensions it measured…
  "attachment-field/image": attachmentEditor([1]),
  // …a PDF, by an icon for its type…
  "attachment-field/other": attachmentEditor([2]),
  // …an id with no record behind it…
  "attachment-field/missing": attachmentEditor([4]),
  // …and two albums holding different attachments, opened out (the test does
  // the opening) into the ones they hold.
  "attachment-field/varied": attachmentEditor([1, 2]),
  // An image attachment in the lightbox.
  "attachment-lightbox/image": {
    width: 640,
    height: 480,
    render: () => (
      <AttachmentLightbox
        attachment={ATTACHMENTS_FIXTURE[0]}
        downloadHref={contentUrl(
          ATTACHMENT_IDS.cover,
          downloadName("Lemonade", "cover"),
        )}
        title={downloadName("Lemonade", "cover")}
        onClose={() => {}}
      />
    ),
  },
  // The record picker on a table of another schema, `/app/playlist`: its
  // records named as the record editor names them.
  "record-picker/other-schema": {
    setup: (stores) => {
      stores.app.actions.setSchemaJson(FIXTURE_APP_SCHEMA_JSON);
      installRecordFixture(0);
    },
    render: () => <OtherSchemaPicker />,
  },
  // The modal record picker on its own: the search box with its sort and
  // display buttons, the results as the embedded records they're about to
  // become, and the "New record" way out. `initialSort`/`initialDisplay` are
  // hard-coded to what `embedSpec` picks for `artist` (see
  // `query/embeddedRecord.test.ts`) — deriving them here would make this story
  // about the generator rather than about the picker.
  "record-picker/basic": {
    render: () => (
      <RecordPicker
        table="artist"
        keyColumn="id"
        initialSort="\\\\name \\\\id"
        initialDisplay="$name"
        runQuery={(q) =>
          Promise.resolve({ rows: fixtureQuery(q), columns: [] })
        }
        onPick={() => {}}
        onCancel={() => {}}
        onCreate={() => {}}
      />
    ),
  },
  // The record picker on albums displayed with their covers, drawn as the
  // query page's results draw them: a square picture, a wide one, a PDF's
  // glyph, an empty box for none, and the missing glyph.
  "record-picker/thumbnails": {
    render: () => (
      <RecordPicker
        table="album"
        keyColumn="id"
        initialSort=""
        initialDisplay="$cover $title"
        runQuery={() => Promise.resolve(PICKER_COVERS)}
        onPick={() => {}}
        onCancel={() => {}}
      />
    ),
  },

  // ── Embedded records ─────────────────────────────────────────────────────
  // One preview widget, from cells alone: a selected member of a multi-record
  // field, wearing the results grid's selected-row fill under its sheen.
  "embedded-record/selected": {
    width: 320,
    // The widget takes the whole width of the row it's given, and sizes itself
    // from it.
    frame: "flex p-2",
    render: () => <EmbeddedRecord cells={["Beyoncé"]} focusable selected />,
  },
  // Every annotation a result column reads, on an embedded record's columns: a
  // hidden one, fixed widths that wrap, alignment, a light small one, and text
  // reshaped by a prefix, a suffix and two formatters.
  "embedded-record/annotated": {
    width: 320,
    frame: "flex p-2",
    render: () => (
      <EmbeddedRecord
        cells={["hidden-id", "Beyoncé", "3.14159", "00:03:42", "12", "lead"]}
        columns={ANNOTATED_EMBED_COLUMNS}
        focusable
      />
    ),
  },
  // Albums previewed with their covers, a line high: a square picture, a wide
  // one fit inside its box and one cropped to fill it, a PDF's glyph, none,
  // and the missing glyph — and one placed right, after the title.
  "embedded-record/thumbnails": {
    width: 320,
    frame: "flex flex-col gap-1 p-2",
    render: () => (
      <>
        {PICKER_COVERS.rows.map(([key, cover, title]) => (
          <EmbeddedRecord
            key={key}
            cells={[cover, title]}
            columns={[COVER_COLUMN, columnMetadataFromAnnotation(null)]}
          />
        ))}
        <EmbeddedRecord
          cells={[ATTACHMENT_IDS.wide, "Kind of Blue"]}
          columns={[
            {
              ...COVER_COLUMN,
              formatter: { ...DEFAULT_THUMBNAIL, fit: "cover" },
            },
            columnMetadataFromAnnotation(null),
          ]}
        />
        <EmbeddedRecord
          cells={[ATTACHMENT_IDS.cover, "Lemonade"]}
          columns={[
            {
              ...COVER_COLUMN,
              formatter: { ...DEFAULT_THUMBNAIL, place: "right" },
            },
            columnMetadataFromAnnotation(null),
          ]}
        />
      </>
    ),
  },
  // A `relativeTime` cell, which keeps counting while nothing else changes.
  "embedded-record/relative-time": {
    width: 320,
    frame: "flex p-2",
    render: () => (
      <EmbeddedRecord
        cells={["2020-01-01 00:00:00"]}
        columns={[
          columnMetadataFromAnnotation({
            formatter: { type: "relativeTime", units: ["minutes"] },
          }),
        ]}
      />
    ),
  },

  // ── Menus, on their own ──────────────────────────────────────────────────
  // The menu system's behavior, with filler rows: `menu.spec.ts` drives these
  // with the pointer and the keyboard rather than shooting them.
  "menu/nested": {
    width: 520,
    height: 300,
    frame: "p-4",
    render: () => (
      <Menu defaultOpen width="160px" trigger={() => null}>
        <NestedMenuBody />
      </Menu>
    ),
  },
  // A context menu raised in the viewport's bottom-right corner, where the
  // menu and every submenu have to pull back inside the edges.
  "menu/context-corner": {
    render: () => (
      <ContextMenu x={1275} y={895} onClose={() => {}}>
        <NestedMenuBody />
      </ContextMenu>
    ),
  },
  // Every column a menu row can fill — checkbox or radio, icon, label,
  // shortcut, submenu chevron — with rows that leave some out, so the snapshot
  // shows each kind of part lining up down the panel whichever rows have one.
  "menu/columns": {
    width: 420,
    height: 340,
    frame: "p-4",
    render: () => (
      <Menu defaultOpen trigger={() => null}>
        <MenuItem icon={Icons.Query} label="New query" command="query.new" />
        <MenuItem
          icon={Icons.ExplorerOpen}
          label="Toggle explorer"
          command="explorer.toggle"
        />
        <MenuItem label="No icon" />
        <MenuSeparator />
        <MenuToggleItem
          kind="checkbox"
          icon={Icons.Filter}
          label="Checked, with icon"
          checked
        />
        <MenuToggleItem
          kind="checkbox"
          label="Unchecked, no icon"
          command="palette.open"
          checked={false}
        />
        <MenuToggleItem
          kind="radio"
          icon={Icons.Querydown}
          label="Radio"
          checked
        />
        <MenuSeparator />
        <MenuSubmenu icon={Icons.Base} label="Submenu">
          <MenuItem label="Inside" />
        </MenuSubmenu>
        <MenuItem icon={Icons.Delete} label="Delete" danger />
      </Menu>
    ),
  },
  // A context menu low on the screen and right of center, with a submenu
  // ("Late") whose rows load after it opens. Its "Loading…" row fits beside
  // the menu, to its right; the dozen wide rows that replace it don't fit
  // there, nor below.
  "menu/late-rows": {
    render: () => (
      <ContextMenu x={760} y={780} width="160px" onClose={() => {}}>
        <MenuItem label="Alpha" />
        <MenuSubmenu label="Late">
          <LateRows />
        </MenuSubmenu>
      </ContextMenu>
    ),
  },
  // A dropdown whose trigger sits in the bottom-right corner: it asks to drop
  // below and left-aligned, and has room for neither.
  "menu/dropdown-corner": {
    render: () => (
      <div className="fixed right-2 bottom-2">
        <Menu
          width="160px"
          trigger={(api) => (
            <button type="button" onClick={() => api.toggle()}>
              Open
            </button>
          )}
        >
          <NestedMenuBody />
        </Menu>
      </div>
    ),
  },
};
