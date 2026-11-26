// The global search: finding an artist, an album or a track by its name, from
// anywhere in the app (the tab bar's magnifier, `search.open`).
//
// What's typed is basic text (`filterStrategy.ts`), searched for in each of the
// three tables with a query of its own. The queries are compiled with no
// prelude at all, so in particular without the tables' "Text search" settings:
// a track query's filter finds tracks by their album's title and their
// artists' names too, which is right for narrowing a list of tracks but wrong
// here, where the user is naming one record and the albums and artists show
// beside the tracks anyway. Without a definition, Querydown's default text
// search looks in every text column of the table, which for these three is the
// name alone: `artist.name`, `album.title`, `track.title`.
//
// Everything each result shows is written out here rather than read from the
// tables' computed columns, which the user can redefine or rename.
//
// Pure: text and a page in, Querydown out; rows in, results out.

import { basicTextToQuerydown } from "./filterStrategy";
import { nounFor } from "./entityNames";
import type { RecordQuery } from "./recordForm";
import type { RecordRows } from "./recordData";

/** A table the search looks in. */
export type SearchKind = "artist" | "album" | "track";

/** Which of them the results show: all three, a page of each, or one, with
 * longer pages. */
export type SearchScope = "all" | SearchKind;

/** The kinds, in the order the results list them. */
export const SEARCH_KINDS: readonly SearchKind[] = ["artist", "album", "track"];

/** The scopes, in the order their toggles sit, each with its toggle's label. */
export const SEARCH_SCOPES: readonly { scope: SearchScope; label: string }[] = [
  { scope: "all", label: "All" },
  { scope: "artist", label: "Artist" },
  { scope: "album", label: "Album" },
  { scope: "track", label: "Track" },
];

/** What a scope's results are headed with: "Artists", … */
export const KIND_HEADINGS: Record<SearchKind, string> = {
  artist: "Artists",
  album: "Albums",
  track: "Tracks",
};

/** Whether a stored value is a scope, for reading one back from storage. */
export function isSearchScope(value: unknown): value is SearchScope {
  return SEARCH_SCOPES.some((s) => s.scope === value);
}

/** The kinds a scope shows. */
export function kindsIn(scope: SearchScope): readonly SearchKind[] {
  return scope === "all" ? SEARCH_KINDS : [scope];
}

/** How many results of a kind a page holds: a few of each with all three
 * showing, more of the one otherwise. */
export function searchPageSize(scope: SearchScope): number {
  return scope === "all" ? 10 : 30;
}

/** The filter a search for `text` compiles: each word a text search term (see
 * `basicTextToQuerydown`). Empty when nothing's been typed but blanks, which
 * searches for nothing at all rather than listing everything. */
export function searchFilter(text: string): string {
  return basicTextToQuerydown(text);
}

/** How a kind's records are found, ordered and shown. The order is a guess at
 * relevance from what a name search can know: the shortest name first, since
 * the closer a name is to what was typed, the less there is of it beyond the
 * words (an artist named exactly what was typed comes before one whose name
 * merely contains it); then the most played; then by name.
 *
 * Every display starts `$id $<name>`; what follows it is the kind's detail. */
const KIND_QUERIES: Record<SearchKind, { sort: string; display: string }> = {
  artist: {
    sort: "\\\\name|length \\\\#play \\d \\\\name",
    display: "$id $name $#track $#track.album.id%distinct",
  },
  album: {
    sort: "\\\\title|length \\\\#play \\d \\\\title",
    display:
      '$id $title $#credit.artist.name%top(\\\\%count \\d)|join(", ") $year',
  },
  track: {
    sort: "\\\\title|length \\\\#play \\d \\\\title",
    display:
      '$id $title $#credit{role:@null}.artist.name%list_all(\\\\order)|join(", ") $album.title',
  },
};

/** One page of a kind's results for `filter` (`searchFilter`'s): `page`, zero
 * based, of `pageSize` results. */
export function searchQuery(
  kind: SearchKind,
  filter: string,
  page: number,
  pageSize: number,
): RecordQuery {
  return {
    base: kind,
    filter,
    ...KIND_QUERIES[kind],
    limit: pageSize,
    offset: page * pageSize,
  };
}

/** How many results of a kind there are for `filter`, in all: one row of one
 * cell. */
export function countQuery(kind: SearchKind, filter: string): RecordQuery {
  return { base: kind, filter, sort: "", display: "$%count" };
}

/** The total a `countQuery` came back with. */
export function countFromRows(rows: RecordRows): number {
  const n = Number(rows[0]?.[0] ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** One result: a record, its name, and a line saying more about it — an
 * artist's tracks and albums, an album's artists and year, a track's artists
 * and album. */
export interface SearchHit {
  kind: SearchKind;
  id: string;
  name: string;
  detail: string;
}

/** `n` `table` records, as words: "1 track", "12 albums". */
function counted(n: number, table: string): string {
  return `${n.toLocaleString("en-US")} ${nounFor(table, n) ?? table}`;
}

/** The results in a `searchQuery`'s rows. A row without an id (which no
 * table here has) is left out. */
export function hitsFromRows(kind: SearchKind, rows: RecordRows): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const [id, name, a, b] of rows) {
    if (!id) continue;
    let parts: (string | null | undefined)[];
    if (kind === "artist") {
      const tracks = Number(a ?? 0);
      const albums = Number(b ?? 0);
      parts = [
        counted(tracks, "track"),
        albums > 0 ? counted(albums, "album") : null,
      ];
    } else {
      parts = [a, b];
    }
    hits.push({
      kind,
      id,
      name: name ?? "",
      detail: parts.filter((p): p is string => !!p).join(" · "),
    });
  }
  return hits;
}
