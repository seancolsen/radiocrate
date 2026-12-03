import type { Preset } from "api-client";
import type { AudioQualityPref } from "../../audio/engine";
import { DEFAULT_EXPANDED } from "../../query/structure";
import {
  definitionFromStored,
  definitionToStored,
  usesPreset,
  type QueryDefinition,
} from "../../query/definition";
import {
  playlistDefinitionFromStored,
  playlistDefinitionToStored,
  type PlaylistDefinition,
} from "../../query/playlist";
import {
  DEFAULT_FIND_OPTIONS,
  parseFindOptions,
  type FindOptions,
} from "../../record/findReplace";
import { NO_CHOICES, type DeleteChoices } from "../../record/deletePlan";
import {
  parseRememberedColumns,
  rememberExclusions,
  type RememberedColumns,
} from "../../query/exportColumns";
import type { AppEnv } from "../env";
import type { Tab } from "./state";
import type { ThemePref } from "./theme";
import { isSearchScope, type SearchScope } from "../../query/globalSearch";

// Everything persisted — the preferences and the open tabs — reads/writes
// through `env.storage` rather than `window.localStorage` directly (state
// management rule 7), so store unit tests can pass a fake. Each getter swallows
// a storage failure (private-mode denial) and falls back to the default.

const SIDEBAR_KEY = "sidebarOpen";

export function storedSidebarOpen(env: AppEnv): boolean {
  try {
    const v = env.storage.getItem(SIDEBAR_KEY);
    if (v === "true") return true;
    if (v === "false") return false;
  } catch {
    // Private-mode localStorage denial — fall back to the default.
  }
  // Open: a new browser (or a new collection, which starts it fresh) shows the
  // explorer beside the page. On a narrow viewport, where it would be a drawer
  // over the page, `AppShell` closes it while no tab is open, so a tab opens
  // with it out of the way.
  return true;
}

export function persistSidebar(env: AppEnv, open: boolean): void {
  try {
    env.storage.setItem(SIDEBAR_KEY, open ? "true" : "false");
  } catch {
    // ignore
  }
}

const THEME_KEY = "theme";

export function storedTheme(env: AppEnv): ThemePref {
  try {
    const v = env.storage.getItem(THEME_KEY);
    if (v === "light" || v === "dark") return v;
  } catch {
    // Private-mode localStorage denial — fall back to system.
  }
  return "system";
}

export function persistTheme(env: AppEnv, pref: ThemePref): void {
  try {
    if (pref === "system") env.storage.removeItem(THEME_KEY);
    else env.storage.setItem(THEME_KEY, pref);
  } catch {
    // ignore
  }
}

const AUDIO_QUALITY_KEY = "audioQuality";

export function storedAudioQuality(env: AppEnv): AudioQualityPref {
  try {
    const v = env.storage.getItem(AUDIO_QUALITY_KEY);
    if (v === "higher") return v;
  } catch {
    // Private-mode localStorage denial — fall back to the default.
  }
  return "lower";
}

export function persistAudioQuality(env: AppEnv, pref: AudioQualityPref): void {
  try {
    if (pref === "lower") env.storage.removeItem(AUDIO_QUALITY_KEY);
    else env.storage.setItem(AUDIO_QUALITY_KEY, pref);
  } catch {
    // ignore
  }
}

const FIND_OPTIONS_KEY = "findOptions";

/** The record editor's find-and-replace toggles, as the user last left them. */
export function storedFindOptions(env: AppEnv): FindOptions {
  try {
    return parseFindOptions(env.storage.getItem(FIND_OPTIONS_KEY));
  } catch {
    // Private-mode localStorage denial — fall back to the defaults.
  }
  return DEFAULT_FIND_OPTIONS;
}

export function persistFindOptions(env: AppEnv, options: FindOptions): void {
  try {
    env.storage.setItem(FIND_OPTIONS_KEY, JSON.stringify(options));
  } catch {
    // ignore
  }
}

const DELETE_CHOICES_KEY = "deleteChoices";

/** The relationships of `value` (an object read from storage) marked `true`. */
function chosen(value: unknown): Record<string, boolean> {
  if (typeof value !== "object" || value === null) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([id, on]) =>
      on === true ? [[id, true]] : [],
    ),
  );
}

/** What the user last chose in the "Delete records" dialog, by relationship:
 * which ones' referring records to delete rather than keep, and which ones'
 * orphaned records to delete. The dialog comes up as it was left the last
 * time records of the same kind were deleted. Only what was chosen is stored;
 * a relationship that isn't there has its default, which deletes nothing
 * more. */
export function storedDeleteChoices(env: AppEnv): DeleteChoices {
  try {
    const raw = env.storage.getItem(DELETE_CHOICES_KEY);
    if (raw === null) return NO_CHOICES;
    const parsed = JSON.parse(raw) as Partial<
      Record<keyof DeleteChoices, unknown>
    >;
    return {
      referencing: chosen(parsed?.referencing),
      orphans: chosen(parsed?.orphans),
    };
  } catch {
    // Private-mode localStorage denial, or a value that isn't JSON — fall
    // back to the defaults.
  }
  return NO_CHOICES;
}

const KEEP_AUDIO_FILES_KEY = "deleteKeepsAudioFiles";

/** Whether the "Delete records" dialog deletes a deleted `file` record's audio
 * file too, as the user last left it. On unless they turned it off; only that
 * is stored. */
export function storedDeleteAudioFiles(env: AppEnv): boolean {
  try {
    return env.storage.getItem(KEEP_AUDIO_FILES_KEY) === null;
  } catch {
    return true;
  }
}

export function persistDeleteAudioFiles(env: AppEnv, on: boolean): void {
  try {
    if (on) env.storage.removeItem(KEEP_AUDIO_FILES_KEY);
    else env.storage.setItem(KEEP_AUDIO_FILES_KEY, "1");
  } catch {
    // ignore
  }
}

const DELETE_FOLDERS_KEY = "deleteLeftoverFolders";

/** Whether the "Delete records" dialog deletes the folders a deletion's audio
 * leaves behind, as the user last left it. Off unless they turned it on; only
 * that is stored. */
export function storedDeleteFolders(env: AppEnv): boolean {
  try {
    return env.storage.getItem(DELETE_FOLDERS_KEY) !== null;
  } catch {
    return false;
  }
}

export function persistDeleteFolders(env: AppEnv, on: boolean): void {
  try {
    if (on) env.storage.setItem(DELETE_FOLDERS_KEY, "1");
    else env.storage.removeItem(DELETE_FOLDERS_KEY);
  } catch {
    // ignore
  }
}

export function persistDeleteChoices(
  env: AppEnv,
  choices: DeleteChoices,
): void {
  try {
    const stored = {
      referencing: chosen(choices.referencing),
      orphans: chosen(choices.orphans),
    };
    if (
      Object.keys(stored.referencing).length === 0 &&
      Object.keys(stored.orphans).length === 0
    ) {
      env.storage.removeItem(DELETE_CHOICES_KEY);
    } else {
      env.storage.setItem(DELETE_CHOICES_KEY, JSON.stringify(stored));
    }
  } catch {
    // ignore
  }
}

const EXPORT_COLUMNS_KEY = "exportColumns";

/** The columns the last export from a page with display preset `preset` left
 * out, if it left any out (see `query/exportColumns.ts`). */
export function storedExportColumns(
  env: AppEnv,
  preset: string,
): RememberedColumns | undefined {
  try {
    return parseRememberedColumns(env.storage.getItem(EXPORT_COLUMNS_KEY))[
      preset
    ];
  } catch {
    // Private-mode localStorage denial: nothing remembered.
  }
  return undefined;
}

/** Remembers which of `visible` an export from a page with display preset
 * `preset` left out (`excluded`, by `ResultColumn.index`), or forgets it when
 * that's none. */
export function persistExportColumns(
  env: AppEnv,
  preset: string,
  visible: readonly { index: number }[],
  excluded: readonly number[],
): void {
  try {
    const all = rememberExclusions(
      parseRememberedColumns(env.storage.getItem(EXPORT_COLUMNS_KEY)),
      preset,
      visible,
      excluded,
    );
    if (Object.keys(all).length === 0) {
      env.storage.removeItem(EXPORT_COLUMNS_KEY);
    } else {
      env.storage.setItem(EXPORT_COLUMNS_KEY, JSON.stringify(all));
    }
  } catch {
    // ignore
  }
}

/** A sidebar width read from storage, clamped; anything unreadable is `fallback`. */
function storedWidth(
  env: AppEnv,
  key: string,
  clamp: (px: number) => number,
  fallback: number,
): number {
  try {
    const v = Number(env.storage.getItem(key));
    if (Number.isFinite(v) && v > 0) return clamp(v);
  } catch {
    // Private-mode localStorage denial — fall back to the default.
  }
  return fallback;
}

function persistWidth(env: AppEnv, key: string, px: number): void {
  try {
    env.storage.setItem(key, String(px));
  } catch {
    // ignore
  }
}

/** Width bounds for the explorer sidebar, in CSS px. Like the record editor's
 * below, the maximum is also capped against the live viewport. */
const EXPLORER_MIN_WIDTH = 160;
const EXPLORER_MAX_WIDTH = 600;
const EXPLORER_DEFAULT_WIDTH = 200;
const EXPLORER_WIDTH_KEY = "explorerWidth";

export function clampExplorerWidth(px: number): number {
  return Math.max(
    EXPLORER_MIN_WIDTH,
    Math.min(EXPLORER_MAX_WIDTH, Math.round(px)),
  );
}

export function storedExplorerWidth(env: AppEnv): number {
  return storedWidth(
    env,
    EXPLORER_WIDTH_KEY,
    clampExplorerWidth,
    EXPLORER_DEFAULT_WIDTH,
  );
}

export function persistExplorerWidth(env: AppEnv, px: number): void {
  persistWidth(env, EXPLORER_WIDTH_KEY, px);
}

/** Width bounds for the record-editor sidebar, in CSS px. The maximum is also
 * capped against the live viewport while dragging (see `RecordEditorPanel`), so
 * these are just the absolute limits a persisted value is trusted within. */
const RECORD_SIDEBAR_MIN_WIDTH = 240;
const RECORD_SIDEBAR_MAX_WIDTH = 800;
const RECORD_SIDEBAR_DEFAULT_WIDTH = 340;
const RECORD_SIDEBAR_KEY = "recordSidebarWidth";

export function clampRecordSidebarWidth(px: number): number {
  return Math.max(
    RECORD_SIDEBAR_MIN_WIDTH,
    Math.min(RECORD_SIDEBAR_MAX_WIDTH, Math.round(px)),
  );
}

export function storedRecordSidebarWidth(env: AppEnv): number {
  return storedWidth(
    env,
    RECORD_SIDEBAR_KEY,
    clampRecordSidebarWidth,
    RECORD_SIDEBAR_DEFAULT_WIDTH,
  );
}

export function persistRecordSidebarWidth(env: AppEnv, px: number): void {
  persistWidth(env, RECORD_SIDEBAR_KEY, px);
}

const EXPANDED_FOLDERS_KEY = "expandedFolders";

/** The explorer folders left expanded (by id). Anything unreadable restores
 * none — every folder starts collapsed. */
export function storedExpandedFolders(env: AppEnv): ReadonlySet<string> {
  try {
    const raw = env.storage.getItem(EXPANDED_FOLDERS_KEY);
    const ids: unknown = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(ids)
        ? ids.filter((id): id is string => typeof id === "string")
        : [],
    );
  } catch {
    // Private-mode denial, or a value that isn't JSON.
    return new Set();
  }
}

export function persistExpandedFolders(
  env: AppEnv,
  ids: ReadonlySet<string>,
): void {
  try {
    if (ids.size === 0) env.storage.removeItem(EXPANDED_FOLDERS_KEY);
    else env.storage.setItem(EXPANDED_FOLDERS_KEY, JSON.stringify([...ids]));
  } catch {
    // Denied or over quota — the folders just start collapsed next time.
  }
}

const SEARCH_SCOPE_KEY = "globalSearchScope";

/** The results the global search last showed: all kinds, or one. Anything
 * unreadable is "all". */
export function storedSearchScope(env: AppEnv): SearchScope {
  try {
    const raw = env.storage.getItem(SEARCH_SCOPE_KEY);
    return isSearchScope(raw) ? raw : "all";
  } catch {
    // Private-mode denial.
    return "all";
  }
}

export function persistSearchScope(env: AppEnv, scope: SearchScope): void {
  try {
    if (scope === "all") env.storage.removeItem(SEARCH_SCOPE_KEY);
    else env.storage.setItem(SEARCH_SCOPE_KEY, scope);
  } catch {
    // Denied or over quota — the search just opens on "All" next time.
  }
}

const STRUCTURE_EXPANDED_KEY = "structureExpanded";

/** The Data structure page's tree items left open (by item id). With no record
 * — a first visit — the tree is as {@link DEFAULT_EXPANDED} has it; anything
 * unreadable restores that too. */
export function storedStructureExpanded(env: AppEnv): string[] {
  try {
    const raw = env.storage.getItem(STRUCTURE_EXPANDED_KEY);
    const ids: unknown = raw ? JSON.parse(raw) : null;
    if (Array.isArray(ids)) {
      return ids.filter((id): id is string => typeof id === "string");
    }
  } catch {
    // Private-mode denial, or a value that isn't JSON.
  }
  return [...DEFAULT_EXPANDED];
}

/** Writes the open tree items through. An empty list is written as one: the
 * user closing everything is a state to come back to, not the absence of
 * one. */
export function persistStructureExpanded(
  env: AppEnv,
  ids: readonly string[],
): void {
  try {
    env.storage.setItem(STRUCTURE_EXPANDED_KEY, JSON.stringify(ids));
  } catch {
    // Denied or over quota — the tree just opens as it does by default.
  }
}

/** An open tab as a previous visit left it: a query or playlist tab with both
 * of its definitions (so unsaved edits survive), or one of the settings pages,
 * which carry nothing of their own. */
export type StoredTab =
  | {
      kind: "query";
      id: string;
      name: string;
      saved: QueryDefinition;
      live: QueryDefinition;
      persisted: boolean;
      folder: string | null;
      pristine?: boolean;
    }
  | {
      kind: "playlist";
      id: string;
      playlistId: string;
      name: string;
      saved: PlaylistDefinition;
      live: PlaylistDefinition;
    }
  | { kind: "shortcuts" }
  | { kind: "structure" }
  | { kind: "log" };

/** The open tabs a previous visit left, in tab-bar order, and the id of the one
 * that was active. */
export interface StoredTabs {
  tabs: StoredTab[];
  activeTabId: string | null;
  /** The unsaved presets those tabs use, which exist nowhere else. */
  unsavedPresets: Preset[];
}

const OPEN_TABS_KEY = "openTabs";
/** Bump when the record's shape changes incompatibly: a record of any other
 * version restores nothing. Adding a tab kind isn't such a change — an older
 * build skips an entry of a kind it doesn't know — and bumping would close
 * every open tab. */
const OPEN_TABS_VERSION = 1;

/** The record as it sits in storage: definitions in their stored string form,
 * the same encoding the backend keeps a saved query in. */
interface OpenTabsRecord {
  version: number;
  activeTabId: string | null;
  /** Absent from records written before queries could use unsaved presets. */
  unsavedPresets?: Preset[];
  tabs: Array<
    | {
        kind: "query";
        id: string;
        name: string;
        saved: string;
        live: string;
        persisted: boolean;
        /** Absent from records written before unsaved queries kept one. */
        folder?: string | null;
        /** Present (and `true`) only for a query the user hasn't touched. */
        pristine?: boolean;
      }
    | {
        kind: "playlist";
        id: string;
        playlistId: string;
        name: string;
        saved: string;
        live: string;
      }
    | { kind: "shortcuts" }
    | { kind: "structure" }
    | { kind: "log" }
  >;
}

/** The open tabs to restore. Nothing unreadable is trusted: no record, another
 * version or a corrupt value restores nothing, and a malformed or duplicate
 * entry is skipped. */
export function storedTabs(env: AppEnv): StoredTabs {
  const none: StoredTabs = { tabs: [], activeTabId: null, unsavedPresets: [] };
  let record: Partial<OpenTabsRecord>;
  try {
    const raw = env.storage.getItem(OPEN_TABS_KEY);
    if (!raw) return none;
    record = JSON.parse(raw) as Partial<OpenTabsRecord>;
  } catch {
    // Private-mode denial, or a value that isn't JSON — start empty.
    return none;
  }
  if (record?.version !== OPEN_TABS_VERSION || !Array.isArray(record.tabs)) {
    return none;
  }

  const tabs: StoredTab[] = [];
  const ids = new Set<string>();
  let shortcuts = false;
  let structure = false;
  let log = false;
  for (const entry of record.tabs as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const t = entry as Record<string, unknown>;
    if (t.kind === "shortcuts" && !shortcuts) {
      shortcuts = true;
      tabs.push({ kind: "shortcuts" });
    } else if (
      // The Data structure page took over from two pages, "Query presets" and
      // "Querydown Prelude": either one left open comes back as it.
      t.kind === "structure" ||
      t.kind === "presets" ||
      t.kind === "prelude"
    ) {
      if (!structure) tabs.push({ kind: "structure" });
      structure = true;
    } else if (t.kind === "log" && !log) {
      log = true;
      tabs.push({ kind: "log" });
    } else if (
      t.kind === "query" &&
      typeof t.id === "string" &&
      typeof t.name === "string" &&
      typeof t.saved === "string" &&
      typeof t.live === "string" &&
      !ids.has(t.id)
    ) {
      ids.add(t.id);
      const persisted = t.persisted !== false;
      tabs.push({
        kind: "query",
        id: t.id,
        name: t.name,
        saved: definitionFromStored(t.saved),
        live: definitionFromStored(t.live),
        persisted,
        folder: typeof t.folder === "string" ? t.folder : null,
        ...(t.pristine === true && { pristine: true }),
      });
    } else if (
      t.kind === "playlist" &&
      typeof t.id === "string" &&
      typeof t.playlistId === "string" &&
      typeof t.name === "string" &&
      typeof t.saved === "string" &&
      typeof t.live === "string" &&
      !ids.has(t.id)
    ) {
      ids.add(t.id);
      tabs.push({
        kind: "playlist",
        id: t.id,
        playlistId: t.playlistId,
        name: t.name,
        saved: playlistDefinitionFromStored(t.saved),
        live: playlistDefinitionFromStored(t.live),
      });
    }
  }
  const active = record.activeTabId;
  return {
    tabs,
    activeTabId: typeof active === "string" ? active : null,
    unsavedPresets: Array.isArray(record.unsavedPresets)
      ? record.unsavedPresets
      : [],
  };
}

/** Writes the open tabs through, or clears the record once none are left. */
export function persistTabs(
  env: AppEnv,
  tabs: readonly Tab[],
  activeTabId: string | null,
  unsavedPresets: readonly Preset[],
): void {
  try {
    if (tabs.length === 0) {
      env.storage.removeItem(OPEN_TABS_KEY);
      return;
    }
    const record: OpenTabsRecord = {
      version: OPEN_TABS_VERSION,
      activeTabId,
      unsavedPresets: unsavedPresets.filter((preset) =>
        tabs.some(
          (t) =>
            (t.kind === "query" || t.kind === "playlist") &&
            usesPreset(t.live, preset.id),
        ),
      ),
      tabs: tabs.map((t): OpenTabsRecord["tabs"][number] => {
        switch (t.kind) {
          case "query":
            return {
              kind: "query",
              id: t.id,
              name: t.name,
              saved: definitionToStored(t.saved),
              live: definitionToStored(t.live),
              persisted: t.persisted,
              folder: t.folder,
              ...(t.pristine && { pristine: true }),
            };
          case "playlist":
            return {
              kind: "playlist",
              id: t.id,
              playlistId: t.playlistId,
              name: t.name,
              saved: playlistDefinitionToStored(t.saved),
              live: playlistDefinitionToStored(t.live),
            };
          case "shortcuts":
            return { kind: "shortcuts" };
          case "structure":
            return { kind: "structure" };
          case "log":
            return { kind: "log" };
        }
      }),
    };
    env.storage.setItem(OPEN_TABS_KEY, JSON.stringify(record));
  } catch {
    // Denied or over quota: this session just won't come back after a reload.
  }
}
