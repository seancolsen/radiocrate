import type { Setting } from "api-client";

// The catalogue of user-configurable settings: every key the app knows, what it
// defaults to when the user hasn't customized it, and how to describe it in the
// UI.
//
// The list is static and lives here, in the frontend, alone. The backend's
// `settings.settings` table (migration 0004) is a bare key/value store that
// holds *only* what the user has changed — a key with no row simply has its
// default from this file. The server interprets no key or value but
// `scan_album_covers`, which the scanner reads, so adding a setting is a change
// to this file plus whatever reads it.

/** What the app knows about one setting, apart from its current value. */
export interface SettingDefinition {
  /** Short human-readable name — the Settings menu entry and the tab name. */
  name: string;
  /** A sentence explaining what the setting does, its editor's help. */
  description: string;
  /** The value in force when the user hasn't customized it (no stored row). */
  default: string;
  /** Feeds the Querydown compiler, so a change leaves the rows on screen
   * answering what they no longer claim to: the open pages run again. */
  compiles?: true;
}

/** The values of `now_playing_album_cover`. */
export const NOW_PLAYING_COVER_SHOWN = "shown";
export const NOW_PLAYING_COVER_HIDDEN = "hidden";

/** The values of `scan_album_covers`. The server reads this one too: a scan
 * looks for new albums' covers unless it's "skip" (`SCAN_ALBUM_COVERS_KEY` in
 * `backend/src/scanner/scan.rs`). */
export const SCAN_ALBUM_COVERS_FIND = "find";
export const SCAN_ALBUM_COVERS_SKIP = "skip";

/** Every setting, keyed by the string stored in `settings.settings."key"`. */
export const SETTINGS = {
  // Empty until the user writes one. What the app defines for every query —
  // each table's computed columns and its settings — isn't here: it's built
  // into definitions of its own, ahead of this (`query/computedColumns.ts`,
  // `query/tableSettings.ts`).
  querydown_prelude: {
    name: "Querydown Prelude",
    description:
      "Querydown definitions of your own, put ahead of every query: constants, functions, custom comparisons. They come after the definitions the app builds from each table's computed columns and settings, so one here wins over one of those.",
    default: "",
    compiles: true,
  },
  // Whether the now-playing bar shows the playing track's album cover: the
  // cover's own menu hides it, the bar's actions menu shows it again.
  now_playing_album_cover: {
    name: "Album cover in now playing",
    description:
      "Whether the now-playing bar shows the playing track's album cover: shown or hidden.",
    default: NOW_PLAYING_COVER_SHOWN,
  },
  // Whether a scan looks for each new album's cover. The one setting the
  // server reads: the onboarding page's "Find album covers", unchecked, turns
  // it off for the first scan and every one after.
  scan_album_covers: {
    name: "Album covers when scanning",
    description:
      "Whether a scan looks for each new album's cover, in its folder and its tracks' tags: find or skip.",
    default: SCAN_ALBUM_COVERS_FIND,
  },
} satisfies Record<string, SettingDefinition>;

/** A key of {@link SETTINGS} — the app's whole settings key space, statically. */
export type SettingKey = keyof typeof SETTINGS;

/** The settings the user has customized. A missing key means "use the default",
 * which is the same thing the absence of a row in `settings.settings` means. */
export type SettingOverrides = Partial<Record<SettingKey, string>>;

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTINGS, key);
}

/** Reads `setting.list` into overrides, dropping keys this build doesn't know.
 * An unknown key is another build's setting, not corruption: it stays in the
 * table untouched, so switching back and forth doesn't lose it. */
export function overridesFromEntries(
  entries: readonly Setting[],
): SettingOverrides {
  const overrides: SettingOverrides = {};
  for (const entry of entries) {
    if (isSettingKey(entry.key)) overrides[entry.key] = entry.value;
  }
  return overrides;
}

/** A setting's value in force: the user's, or the built-in default. */
export function settingValue(
  overrides: SettingOverrides,
  key: SettingKey,
): string {
  return overrides[key] ?? SETTINGS[key].default;
}

/** Whether a change to `key` re-runs the open pages
 * ({@link SettingDefinition.compiles}). */
export function settingCompiles(key: SettingKey): boolean {
  const definition: SettingDefinition = SETTINGS[key];
  return definition.compiles === true;
}

/** The overrides after setting `key` to `value` — with a value equal to the
 * default recorded as *no* override, so "customized" stays the same question as
 * "differs from the default" and the stored row disappears (see
 * `store.saveSetting`). */
export function withSetting(
  overrides: SettingOverrides,
  key: SettingKey,
  value: string,
): SettingOverrides {
  const next = { ...overrides };
  if (value === SETTINGS[key].default) delete next[key];
  else next[key] = value;
  return next;
}
