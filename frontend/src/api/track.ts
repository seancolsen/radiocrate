// Track-level API calls behind the now-playing bar: the metadata a playing
// track shows, and the play log it writes.

import type { DmlOperation } from "api-client";
import type { TrackRegion } from "../audio/engine";
import { isListLikeValue, runSql, stringifyArrowValue } from "./query";
import { nowUtcText } from "../query/timestamps";

/** What the now-playing bar shows for a track. */
export interface TrackMetadata {
  title: string | null;
  /** Credited artists in credit order (joined with ", " for display). */
  artists: string[];
  /** The file's length in seconds, as the scanner measured it. A transcoded
   * stream carries no length of its own, so this is the only one it has. */
  duration: number | null;
  /** The stretch of the file the track is, or `null` when it's the whole of
   * it. */
  region: TrackRegion | null;
  /** The cover of the track's album: an attachment's id, or `null` when it
   * has none (or no album). */
  cover: string | null;
  /** The track's album, or `null` when it's on none. */
  album: { id: string; title: string | null } | null;
}

/** Escapes a value for embedding in a single-quoted SQL literal. */
function sqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

/** Fetches a track's title, credited artists, album and its cover. Returns `undefined` when the id
 * matches no row (or the query fails) — the bar just shows nothing rather than
 * an error. */
export async function fetchTrackMetadata(
  trackId: string,
): Promise<TrackMetadata | undefined> {
  const sql =
    `with a as (` +
    `select c.track, array_agg(ar.name order by c."order") as artists ` +
    `from credit c join artist ar on ar.id = c.artist ` +
    `group by c.track` +
    `) ` +
    // `epoch` turns the INTERVAL into seconds as a DOUBLE, which Arrow JS
    // decodes natively (it can't decode DuckDB's intervals).
    `select t.id::text as id, t.title, a.artists, ` +
    `epoch(f.duration) as duration, t.file::text as file, ` +
    `epoch(t.start_position) as start_at, epoch(t.end_position) as end_at, ` +
    `al.cover as cover, al.id::text as album_id, al.title as album_title ` +
    `from track t left join file f on f.id = t.file ` +
    `left join album al on al.id = t.album ` +
    `left join a on a.track = t.id ` +
    `where t.id = TRY_CAST('${sqlLiteral(trackId)}' as UUID);`;

  try {
    const table = await runSql(sql);
    const row = table.get(0);
    if (!row) return undefined;
    const title = row["title"];
    const artists = row["artists"];
    const duration: unknown = row["duration"];
    const file: unknown = row["file"];
    const cover: unknown = row["cover"];
    const albumId: unknown = row["album_id"];
    const albumTitle: unknown = row["album_title"];
    const seconds = (value: unknown): number | null =>
      typeof value === "number" && Number.isFinite(value) ? value : null;
    const start = seconds(row["start_at"]);
    const end = seconds(row["end_at"]);
    return {
      region:
        file != null && (start !== null || end !== null)
          ? { file: stringifyArrowValue(file), start: start ?? 0, end }
          : null,
      duration:
        typeof duration === "number" && Number.isFinite(duration)
          ? duration
          : null,
      title: title == null ? null : stringifyArrowValue(title),
      cover: cover == null ? null : stringifyArrowValue(cover),
      album:
        albumId == null
          ? null
          : {
              id: stringifyArrowValue(albumId),
              title:
                albumTitle == null ? null : stringifyArrowValue(albumTitle),
            },
      artists: isListLikeValue(artists)
        ? Array.from(artists as Iterable<unknown>)
            .filter((a) => a != null)
            .map((a) => stringifyArrowValue(a))
        : [],
    };
  } catch (err) {
    console.error("track metadata fetch failed", err);
    return undefined;
  }
}

/** The id of the rating `trackId` holds: `null` for an unrated track, and
 * `undefined` when the track can't be read (it matches no row, or the query
 * failed). */
export async function fetchTrackRatingId(
  trackId: string,
): Promise<string | null | undefined> {
  const sql =
    `select t.rating::text as rating from track t ` +
    `where t.id = TRY_CAST('${sqlLiteral(trackId)}' as UUID);`;
  try {
    const row = (await runSql(sql)).get(0);
    if (!row) return undefined;
    const rating = row["rating"];
    return rating == null ? null : stringifyArrowValue(rating);
  } catch (err) {
    console.error("track rating fetch failed", err);
    return undefined;
  }
}

/** The current moment as the literal DuckDB casts into the `play.timestamp`
 * (`timestamp_s`) column: UTC civil time, `YYYY-MM-DD HH:MM:SS`, as every
 * stored timestamp is (specs/2026-11-utc-timestamps/decision.md) — so
 * `NOW()`-relative filters like `last_play:<1h` see it where it belongs. */
function nowTimestamp(): string {
  return nowUtcText();
}

/** The DML operation logging a completed play of `trackId`, timestamped now.
 *
 * Building the operation rather than sending it is what lets the store run it
 * against the result row the track is playing from (see `query/rowDml.ts`), so
 * the row's play count moves with the log. */
export function playInsert(trackId: string): DmlOperation {
  return {
    id: "play",
    operation: "insert",
    table: "play",
    values: { track: trackId, timestamp: nowTimestamp() },
  };
}

/** The DML operations giving every track in `keys` the rating `ratingId` — the
 * "Rate" action, which acts on every track it was taken on.
 *
 * Built rather than sent, for the same reason {@link playInsert} is: the store
 * runs them against the result rows those tracks sit on, so the rows show the
 * new rating (and anything the query derives from it) as soon as the write
 * lands. One operation per track, each with an id of its own — `DmlResult` is
 * keyed by operation id, so two operations sharing one would collide.
 */
export function ratingUpdates(
  keys: readonly (readonly { column: string; value: string }[])[],
  ratingId: string,
): DmlOperation[] {
  return keys.map((key, index) => ({
    id: `rating${index + 1}`,
    operation: "update",
    table: "track",
    where: Object.fromEntries(key.map((part) => [part.column, part.value])),
    values: { rating: ratingId },
  }));
}
