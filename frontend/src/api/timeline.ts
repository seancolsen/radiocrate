// What the timeline manager and the audio engine read about the stretches of
// audio files that tracks are (`track.start_position` / `end_position`).
//
// Raw SQL, not Querydown: these are the app's own reads of its own columns,
// which have to work whatever the user's prelude or presets say.

import type { TrackRegion } from "../audio/engine";
import {
  trackNumberText,
  type TimelineTrack,
  type TrackSource,
} from "../audio/timeline";
import { runSql, stringifyArrowValue } from "./query";

/** Escapes a value for embedding in a single-quoted SQL literal. */
function sqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

/** A cell that's a number, or `null`. An INTERVAL is read through `epoch`,
 * which gives seconds as a DOUBLE: Arrow JS can't decode DuckDB's
 * intervals. */
function numberOrNull(value: unknown): number | null {
  if (typeof value === "bigint") return Number(value);
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function textOrNull(value: unknown): string | null {
  return value == null ? null : stringifyArrowValue(value);
}

/** Every track that isn't its whole file, by id: the stretch of its file that
 * it is. Few tracks are, so this is a short list however big the library. */
export async function fetchTrackRegions(): Promise<Map<string, TrackRegion>> {
  const table = await runSql(
    `select t.id::text as id, t.file::text as file, ` +
      `epoch(t.start_position) as start_at, epoch(t.end_position) as end_at ` +
      `from track t ` +
      `where t.start_position is not null or t.end_position is not null;`,
  );
  const regions = new Map<string, TrackRegion>();
  for (const row of table) {
    const id = textOrNull(row["id"]);
    const file = textOrNull(row["file"]);
    if (id === null || file === null) continue;
    regions.set(id, {
      file,
      start: numberOrNull(row["start_at"]) ?? 0,
      end: numberOrNull(row["end_at"]),
    });
  }
  return regions;
}

/** An audio file and the tracks on it, as the timeline manager opens them. */
export interface FileTimeline {
  file: {
    id: string;
    /** Where the file is in the collection (`./Artist/Album/01 Song.flac`). */
    path: string;
    /** Its length in seconds, as the scanner measured it. */
    duration: number | null;
  };
  /** The file's tracks, in the order they come in it. */
  tracks: TimelineTrack[];
}

/** The file that track `trackId` plays from, and every track on it.
 * `undefined` when there's no such track. Throws when the read fails. */
export async function fetchFileTimeline(
  trackId: string,
): Promise<FileTimeline | undefined> {
  const table = await runSql(
    `select t.id::text as id, t.title, t.track_number, ` +
      `epoch(t.start_position) as start_at, epoch(t.end_position) as end_at, ` +
      `f.id::text as file, f.path, epoch(f.duration) as duration ` +
      `from track t join file f on f.id = t.file ` +
      `where t.file = (select file from track ` +
      `where id = TRY_CAST('${sqlLiteral(trackId)}' as UUID)) ` +
      `order by coalesce(epoch(t.start_position), 0), ` +
      `coalesce(epoch(t.end_position), 1e18), t.id::text;`,
  );
  const first = table.get(0);
  if (!first) return undefined;
  const tracks: TimelineTrack[] = [];
  for (const row of table) {
    const id = textOrNull(row["id"]);
    if (id === null) continue;
    tracks.push({
      id,
      added: false,
      copyOf: null,
      splitFrom: null,
      title: textOrNull(row["title"]) ?? "",
      trackNumber: trackNumberText(numberOrNull(row["track_number"])),
      start: numberOrNull(row["start_at"]),
      end: numberOrNull(row["end_at"]),
    });
  }
  return {
    file: {
      id: textOrNull(first["file"]) ?? "",
      path: textOrNull(first["path"]) ?? "",
      duration: numberOrNull(first["duration"]),
    },
    tracks,
  };
}

/** What tracks added from each of `trackIds` copy from it: its album, its
 * disc and its credits. A track that's gone has no entry. */
export async function fetchTrackSources(
  trackIds: readonly string[],
): Promise<Map<string, TrackSource>> {
  const sources = new Map<string, TrackSource>();
  if (trackIds.length === 0) return sources;
  const ids = trackIds
    .map((id) => `TRY_CAST('${sqlLiteral(id)}' as UUID)`)
    .join(", ");
  const [tracks, credits] = await Promise.all([
    runSql(
      `select id::text as id, album::text as album, disc_number ` +
        `from track where id in (${ids});`,
    ),
    runSql(
      `select track::text as track, artist::text as artist, "order", ` +
        `role::text as role from credit where track in (${ids}) ` +
        `order by "order", artist::text;`,
    ),
  ]);
  const credited = new Map<string, TrackSource["credits"][number][]>();
  for (const row of credits) {
    const track = textOrNull(row["track"]);
    const artist = textOrNull(row["artist"]);
    if (track === null || artist === null) continue;
    const list = credited.get(track) ?? [];
    list.push({
      artist,
      order: numberOrNull(row["order"]),
      role: textOrNull(row["role"]),
    });
    credited.set(track, list);
  }
  for (const row of tracks) {
    const id = textOrNull(row["id"]);
    if (id === null) continue;
    sources.set(id, {
      album: textOrNull(row["album"]),
      discNumber: numberOrNull(row["disc_number"]),
      credits: credited.get(id) ?? [],
    });
  }
  return sources;
}
