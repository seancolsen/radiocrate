// The app's own presets: a display and a sort for every one of its tables,
// applied by default where it has one, and a few filters. They're read-only
// and always listed (under "Built-in presets"), and the user customizes one by
// making an editable copy of it. See specs/2026-12-built-in-defaults (§4.4).
//
// A query names a built-in by its id, as it names one of the user's presets by
// its UUID. The id is `builtin:<table>/<section>/<slug>`, fixed forever: saved
// queries name it. The name is only a label, so a release can rename a preset
// freely. One that's dropped stays here, `retired`, so the queries using it
// still run.
//
// Every built-in names only what the app locks (`LOCKED_TABLES`), its own
// computed columns and comparisons, and Querydown's functions, so no structure
// change the app allows can break one. A test holds them to that.

import type { FilterStrategy, Preset } from "api-client";
import { hasSingleDefault, type Section } from "../definition";

/** One of the app's presets, as code defines it. */
export interface BuiltInPreset {
  /** `builtin:<table>/<section>/<slug>`. */
  id: string;
  name: string;
  baseTable: string;
  section: Section;
  definition: string;
  /** How a filter's definition is read. Querydown, unless it says. */
  filterStrategy?: FilterStrategy;
  /** Whether it's applied by default, unless the user has said otherwise. */
  isDefault: boolean;
  /** Dropped: no longer listed, and never a default, but the queries that use
   * it still resolve it. */
  retired?: boolean;
}

/** What every built-in preset's id starts with, which no UUID does. */
export const BUILT_IN_PRESET_PREFIX = "builtin:";

export const BUILT_IN_PRESETS: readonly BuiltInPreset[] = [
  {
    id: "builtin:album/display/basic",
    name: "Basic",
    baseTable: "album",
    section: "display",
    definition: String.raw`$id @{hide:yes}
$cover
$title @{width:[150 200]}
$year @{width:35}
$main_artists @{width:[200 300]}
$track_count @{suffix:[" track" " tracks"] width:50 color:light size:small align:right}
$play_count @{suffix:[' play' ' plays'] width:55 align:right color:light size:small}
$avg_rating @{suffix:' avg rating' size:small color:light formatter:{type:number decimalPlaces:1} width:70 align:right}
$added @{width:90 prefix:'added ' formatter:{type:relativeTime} color:light size:small}`,
    isDefault: true,
  },
  {
    id: "builtin:album/filter/added-recently",
    name: "Added recently",
    baseTable: "album",
    section: "filter",
    definition: String.raw`added:<6m`,
    isDefault: false,
  },
  {
    id: "builtin:album/sort/artist-year",
    name: "artist, year",
    baseTable: "album",
    section: "sort",
    definition: String.raw`\\main_artists \\year \d \\title \\id`,
    isDefault: true,
  },
  {
    id: "builtin:album/sort/year",
    name: "year",
    baseTable: "album",
    section: "sort",
    definition: String.raw`\\year \d
\\id`,
    isDefault: false,
  },
  {
    id: "builtin:artist/display/basic",
    name: "Basic",
    baseTable: "artist",
    section: "display",
    definition: String.raw`$id @{hide:yes}
$name @{width:[200 300]}
$album_count @{suffix:[" album" " albums"] width:50 color:light size:small align:right}
$track_count @{suffix:[" track" " tracks"] width:50 color:light size:small align:right}
$play_count @{suffix:[' play' ' plays'] width:55 align:right color:light size:small}
$avg_rating @{suffix:' avg rating' size:small color:light formatter:{type:number decimalPlaces:1} width:70 align:right}`,
    isDefault: true,
  },
  {
    id: "builtin:artist/filter/new",
    name: "New",
    baseTable: "artist",
    section: "filter",
    definition: String.raw`added:<6m`,
    isDefault: false,
  },
  {
    id: "builtin:artist/sort/name",
    name: "name",
    baseTable: "artist",
    section: "sort",
    definition: String.raw`\\name`,
    isDefault: true,
  },
  {
    id: "builtin:artist_ignored_album/display/basic",
    name: "Basic",
    baseTable: "artist_ignored_album",
    section: "display",
    definition: String.raw`$artist @{hide:yes}
$ignored_album @{hide:yes}
$artist.name
$ignored_album.title
$ignored_album.timestamp|to_date`,
    isDefault: true,
  },
  {
    id: "builtin:artist_ignored_album/sort/artist-album",
    name: "Artist, album",
    baseTable: "artist_ignored_album",
    section: "sort",
    definition: String.raw`\\artist.name
\\ignored_album.title`,
    isDefault: true,
  },
  {
    id: "builtin:credit/display/basic",
    name: "Basic",
    baseTable: "credit",
    section: "display",
    definition: String.raw`$track @{hide:yes}
$artist @{hide:yes}
$artist.name @{width:[200 300]}
$track.title @{width:[200 400]}
$track.album.title @{size:small color:light width:[100 200]}
$role.name|if_null('Main artist') @{prefix:'(' suffix:')' size:small color:light width:70}
$order @{prefix:'#' size:small color:light width:20}`,
    isDefault: true,
  },
  {
    id: "builtin:credit/sort/artist-album",
    name: "artist, album",
    baseTable: "credit",
    section: "sort",
    definition: String.raw`\\artist.name
\\track.album.year
\\track.album.title
\\track.disc_number
\\track.track_number
\\track.id`,
    isDefault: true,
  },
  {
    id: "builtin:file/display/path",
    name: "Path",
    baseTable: "file",
    section: "display",
    definition: String.raw`$id @{hide:yes}
$path @{truncate:start}`,
    isDefault: true,
  },
  {
    id: "builtin:file/sort/path",
    name: "Path",
    baseTable: "file",
    section: "sort",
    definition: String.raw`\\path`,
    isDefault: true,
  },
  {
    id: "builtin:ignored_album/display/basic",
    name: "Basic",
    baseTable: "ignored_album",
    section: "display",
    definition: String.raw`$id @{hide:yes}
$title @{width:[150 200]}
$year @{width:35}
$artists @{width:[200 300]}
$timestamp|to_date @{prefix:'Ignored ' color:light size:small}
$reason @{color:light}`,
    isDefault: true,
  },
  {
    id: "builtin:ignored_album/sort/latest",
    name: "Latest",
    baseTable: "ignored_album",
    section: "sort",
    definition: String.raw`\\timestamp \d`,
    isDefault: true,
  },
  {
    id: "builtin:play/display/basic",
    name: "Basic",
    baseTable: "play",
    section: "display",
    definition: String.raw`$track @{hide:yes}
$track.id @{hide:yes}
$timestamp \sd @{width:150 formatter:{type:relativeTime} prefix:"played " color:light}
$track.title @{width:[200 300]}
$track.artists @{width:[200 400]}
$track.rating.symbol @{width:20 align:center}`,
    isDefault: true,
  },
  {
    id: "builtin:play/sort/recent-first",
    name: "recent first",
    baseTable: "play",
    section: "sort",
    definition: String.raw`\\timestamp \d \\track.id`,
    isDefault: true,
  },
  {
    id: "builtin:rating/display/basic",
    name: "Basic",
    baseTable: "rating",
    section: "display",
    definition: String.raw`$id @{hide:yes}
$value $symbol
$description
$#track @{suffix:' tracks' color:light size:small}`,
    isDefault: true,
  },
  {
    id: "builtin:rating/sort/value",
    name: "value",
    baseTable: "rating",
    section: "sort",
    definition: String.raw`\\value`,
    isDefault: true,
  },
  {
    id: "builtin:role/display/basic",
    name: "Basic",
    baseTable: "role",
    section: "display",
    definition: String.raw`$id @{hide:yes}
$name
$#credit @{color:light suffix:[' credit' ' credits']}`,
    isDefault: true,
  },
  {
    id: "builtin:role/sort/name",
    name: "Name",
    baseTable: "role",
    section: "sort",
    definition: String.raw`\\name`,
    isDefault: true,
  },
  {
    id: "builtin:tag/display/basic",
    name: "Basic",
    baseTable: "tag",
    section: "display",
    definition: String.raw`$id @{hide:yes}
$name
$track_count @{suffix:[' track' ' tracks'] color:light}`,
    isDefault: true,
  },
  {
    id: "builtin:tag/sort/most-tracks",
    name: "Most tracks",
    baseTable: "tag",
    section: "sort",
    definition: String.raw`\\track_count \d`,
    isDefault: false,
  },
  {
    id: "builtin:tag/sort/name",
    name: "Name",
    baseTable: "tag",
    section: "sort",
    definition: String.raw`\\name`,
    isDefault: true,
  },
  {
    id: "builtin:track/display/basic",
    name: "Basic",
    baseTable: "track",
    section: "display",
    definition: String.raw`$id @{hide:yes}
$artists @{width:[120 400]}
$title @{width:[100 400]}
$year @{width:35}
$duration @{width:30 align:right size:small formatter:{type:duration}}
$rating.symbol @{width:20 align:center}
$play_count @{suffix:'𝅘𝅥𝅮' width:25 align:right}
$last_play @{width:[80 150] formatter:{type:relativeTime}}`,
    isDefault: true,
  },
  {
    id: "builtin:track/filter/good",
    name: "Good",
    baseTable: "track",
    section: "filter",
    definition: String.raw`!rating:<0`,
    isDefault: false,
  },
  {
    id: "builtin:track/filter/great",
    name: "Great",
    baseTable: "track",
    section: "filter",
    definition: String.raw`rating:>0`,
    isDefault: false,
  },
  {
    id: "builtin:track/filter/not-played",
    name: "Not played",
    baseTable: "track",
    section: "filter",
    definition: String.raw`play_count:0`,
    isDefault: false,
  },
  {
    id: "builtin:track/filter/not-played-recently",
    name: "Not played recently",
    baseTable: "track",
    section: "filter",
    definition: String.raw`!last_play:<1m`,
    isDefault: false,
  },
  {
    id: "builtin:track/sort/added-recently",
    name: "Added recently",
    baseTable: "track",
    section: "sort",
    definition: String.raw`\\added \d
\\album.year
\\album.title
\\album.id
\\disc_number
\\track_number
\\id`,
    isDefault: false,
  },
  {
    id: "builtin:track/sort/artist-album-year",
    name: "Artist, album, year",
    baseTable: "track",
    section: "sort",
    definition: String.raw`\\album.main_artists
\\album.year \d
\\album.title
\\disc_number
\\track_number`,
    isDefault: true,
  },
  {
    id: "builtin:track_tag/display/basic",
    name: "Basic",
    baseTable: "track_tag",
    section: "display",
    definition: String.raw`$track @{hide:yes}
$tag @{hide:yes}
$track.main_artists @{size:small width:[100 200]}
$track.title
$tag.name @{width:[150 300]}`,
    isDefault: true,
  },
  {
    id: "builtin:track_tag/sort/most-popular",
    name: "Most popular",
    baseTable: "track_tag",
    section: "sort",
    definition: String.raw`\\track.#play \d
\\track.id
\\tag.track_count \d
\\tag.id`,
    isDefault: true,
  },
];

const BY_ID = new Map(BUILT_IN_PRESETS.map((p) => [p.id, p]));

/** Whether `id` names one of the app's presets (retired or not). */
export const isBuiltInPresetId = (id: string): boolean =>
  id.startsWith(BUILT_IN_PRESET_PREFIX);

/** The built-in preset `id`, if there is one. */
export const builtInPreset = (id: string): BuiltInPreset | undefined =>
  BY_ID.get(id);

/** Whether preset `id` is listed wherever presets are offered: anything but a
 * retired built-in. */
export const isListedPreset = (id: string): boolean =>
  BY_ID.get(id)?.retired !== true;

/** Built-in `p` as the preset everything else handles, a default or not. */
function asPreset(p: BuiltInPreset, isDefault: boolean): Preset {
  return {
    id: p.id,
    name: p.name,
    baseTable: p.baseTable,
    section: p.section,
    definition: p.definition,
    filterStrategy: p.filterStrategy ?? "querydown",
    isDefault,
    createdAt: 0,
    modifiedAt: 0,
  };
}

const slotKey = (table: string, section: string) => `${table}\u0000${section}`;

/** Whether each built-in is a default, given the user's `choices`
 * (`app.built_in_preset_default`, by id) and the user's own `presets`.
 *
 * A built-in is a default when the user's choice says so, or, with no choice,
 * when the code does. A retired one never is. A sort or display takes one
 * default, and where the user's own preset is the default it wins over a
 * built-in: a library whose own defaults predate the built-ins keeps opening
 * queries as it did. Two built-ins left defaults of one sort or display (which
 * the writes never leave) settle on one the user chose over one the code did. */
export function builtInDefaults(
  presets: readonly Preset[],
  choices: Readonly<Record<string, boolean>>,
): Map<string, boolean> {
  const userDefaults = new Set(
    presets
      .filter((p) => p.isDefault && !isBuiltInPresetId(p.id))
      .map((p) => slotKey(p.baseTable, p.section)),
  );
  const result = new Map<string, boolean>();
  const taken = new Map<string, BuiltInPreset>();
  for (const p of BUILT_IN_PRESETS) {
    const choice = choices[p.id];
    let isDefault = !p.retired && (choice ?? p.isDefault);
    if (isDefault && hasSingleDefault(p.section)) {
      const slot = slotKey(p.baseTable, p.section);
      if (userDefaults.has(slot)) {
        isDefault = false;
      } else {
        const holder = taken.get(slot);
        if (!holder) {
          taken.set(slot, p);
        } else if (choice === true && choices[holder.id] !== true) {
          result.set(holder.id, false);
          taken.set(slot, p);
        } else {
          isDefault = false;
        }
      }
    }
    result.set(p.id, isDefault);
  }
  return result;
}

/** The presets everything uses: every built-in, retired ones included, a
 * default or not as {@link builtInDefaults} has it, then the user's
 * `presets` (any built-in among them is replaced). */
export function withBuiltInPresets(
  presets: readonly Preset[],
  choices: Readonly<Record<string, boolean>>,
): Preset[] {
  const own = presets.filter((p) => !isBuiltInPresetId(p.id));
  const defaults = builtInDefaults(own, choices);
  return [
    ...BUILT_IN_PRESETS.map((p) => asPreset(p, defaults.get(p.id) ?? false)),
    ...own,
  ];
}
