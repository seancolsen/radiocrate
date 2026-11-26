// Ignoring albums as they're deleted: a record that the user decided against
// an album, so they know not to download it again (migration 0022).
//
// The planner (`deletePlan.ts`) knows no table by name; this module knows the
// ones ignoring takes. An album is ignored whenever a deletion takes it, asked
// for or as the orphan of its deleted tracks: it's deleted like any other
// record, and the same request goes on to write an `ignored_album` record for
// it, standing on its own with the album's title and year, and an
// `artist_ignored_album` record for each of its main artists. Those are read
// before anything is written, since the deletion may take the credits they're
// read from, and spared from deletion as orphans, since the new records refer
// to them.

import type { DmlOperation } from "api-client";
import type { RecordKey } from "../query/recordForm";
import type { DeletePlan, PlanOptions } from "./deletePlan";

/** The table whose records can be ignored as they're deleted. */
export const IGNORABLE_TABLE = "album";

/** The tables ignoring an album reads or writes. */
const TABLES = [
  IGNORABLE_TABLE,
  "ignored_album",
  "artist_ignored_album",
  "track",
  "credit",
  "artist",
];

/** Whether the library has the tables ignoring albums takes, which its
 * migrations made. */
export function canIgnore(tables: readonly { name: string }[]): boolean {
  const names = new Set(tables.map((t) => t.name));
  return TABLES.every((name) => names.has(name));
}

/** What an ignored album keeps of an album. */
export interface AlbumToIgnore {
  /** Blank for an album with no title. */
  title: string;
  year: number | null;
  /** The artists an `artist_ignored_album` record ties it to. */
  artists: readonly string[];
}

/** What ignoring some albums needs to know of them, by album id. An album
 * that's gone isn't there. */
export type IgnoreInfo = ReadonlyMap<string, AlbumToIgnore>;

/** Runs a query, giving every cell as text, `null` for NULL. */
export type SqlLoader = (
  sql: string,
) => Promise<readonly (readonly (string | null)[])[]>;

/** How many albums one query's `IN (…)` lists. */
const CHUNK = 1000;

const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`;
const inList = (values: readonly string[]): string =>
  `(${values.map(literal).join(", ")})`;

/** The SQL giving each of `albums` as `[id, title, year]`. */
export function ignoreAlbumsSql(albums: readonly string[]): string {
  return (
    `SELECT id::text, title, year::text FROM main.album ` +
    `WHERE id IN ${inList(albums)}`
  );
}

/** The SQL listing the artists to tie each of `albums` to: `[album, artist]`
 * rows. They're its main artists, as the album's `main_artists` computed
 * column has them (`#credit.artist.name%top(\\%count \d)`): the artists with
 * the most credits on its tracks, every one of them on a tie. That leaves out
 * the featured artists of an album that's one artist's work, and keeps both
 * artists of a collaboration credited jointly throughout. */
export function ignoreArtistsSql(albums: readonly string[]): string {
  return (
    `SELECT t.album::text AS album, a.id::text AS artist ` +
    `FROM main.track t ` +
    `JOIN main.credit c ON c.track = t.id ` +
    `JOIN main.artist a ON a.id = c.artist ` +
    `WHERE t.album IN ${inList(albums)} ` +
    `GROUP BY t.album, a.id ` +
    `QUALIFY rank() OVER (PARTITION BY t.album ORDER BY count(*) DESC) = 1 ` +
    `ORDER BY album, artist`
  );
}

/** The ids of the albums `plan` deletes, in the order it found them. */
export function albumsToIgnore(plan: Pick<DeletePlan, "deleted">): string[] {
  return albumIds(plan.deleted.get(IGNORABLE_TABLE) ?? []);
}

/** The album ids `keys` name. */
export function albumIds(keys: readonly RecordKey[]): string[] {
  return keys.flatMap(
    (key) => key.find((part) => part.column === "id")?.value ?? [],
  );
}

/** Reads what ignoring `albums` needs, through `load`. */
export async function loadIgnoreInfo(
  albums: readonly string[],
  load: SqlLoader,
): Promise<IgnoreInfo> {
  const info = new Map<string, AlbumToIgnore>();
  const artists = new Map<string, string[]>();
  for (let i = 0; i < albums.length; i += CHUNK) {
    const chunk = albums.slice(i, i + CHUNK);
    for (const [album, artist] of await load(ignoreArtistsSql(chunk))) {
      if (album == null || artist == null) continue;
      const list = artists.get(album) ?? [];
      list.push(artist);
      artists.set(album, list);
    }
    for (const [id, title, year] of await load(ignoreAlbumsSql(chunk))) {
      if (id == null) continue;
      info.set(id, {
        title: title ?? "",
        year: year == null ? null : Number(year),
        artists: artists.get(id) ?? [],
      });
    }
  }
  return info;
}

/** The records a deletion that ignores albums mustn't delete as orphans: the
 * artists the new records tie the albums to. */
export function ignoreSpare(info: IgnoreInfo): PlanOptions["spare"] {
  return {
    artist: new Set([...info.values()].flatMap((album) => album.artists)),
  };
}

/** The DML operations ignoring `albums` (the ones the plan deletes), after the
 * deletion's own: an `ignored_album` record for each, with `reason` (none
 * when it's blank) and `timestamp` (UTC, `nowUtcText()`), and its artists tied
 * to it. An album `info` hasn't got is passed over. */
export function ignoreOperations(
  albums: readonly string[],
  info: IgnoreInfo,
  reason: string,
  timestamp: string,
): DmlOperation[] {
  const why = reason.trim() === "" ? null : reason.trim();
  const operations: DmlOperation[] = [];
  albums.forEach((album, i) => {
    const known = info.get(album);
    if (!known) return;
    const id = `ignore${i}`;
    operations.push({
      operation: "insert",
      id,
      table: "ignored_album",
      values: { title: known.title, year: known.year, timestamp, reason: why },
    });
    known.artists.forEach((artist, j) => {
      operations.push({
        operation: "insert",
        id: `${id}.artist${j}`,
        table: "artist_ignored_album",
        values: { artist, ignored_album: { id } },
      });
    });
  });
  return operations;
}
