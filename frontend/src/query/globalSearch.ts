// The global search: finding an artist, an album or a track by its name, from
// anywhere in the app (the tab bar's magnifier, `search.open`).
//
// What's typed is basic text (`filterStrategy.ts`), searched for in each of the
// three tables with a query of its own: each word must be in the record's name
// (`artist.name`, `album.title`, `track.title`). Not through a text search: a
// track's "Text search" setting finds tracks by their album's title and their
// artists' names too, which is right for narrowing a list of tracks but wrong
// here, where the user is naming one record and the albums and artists show
// beside the tracks anyway. The name is named in the filter itself, so the same
// filter finds the same records in a query tab of its own, under the prelude
// (`searchTabFilter`). These queries are compiled with no prelude at all, so a
// broken one can't break the search.
//
// With one kind showing, the text can be Querydown instead, as a query page's
// filter can. That's compiled under the prelude, so it reads as it would on a
// query page: computed columns, custom comparisons and the table's text search
// all work, and a query tab opened on it finds the same records.
//
// Everything each result shows is written out here rather than read from the
// tables' computed columns, which the user can redefine or rename.
//
// Pure: text and a page in, Querydown out; rows in, results out.

import type { FilterParts } from "./definition";
import { nounFor } from "./entityNames";
import type { FilterStrategy } from "./filterStrategy";
import { quoteValue, underDefinitions, type RecordQuery } from "./recordForm";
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

/** Whether a scope lets the text be read as Querydown: one with a single kind
 * showing, since a filter is written against one table. */
export function offersQuerydown(scope: SearchScope): boolean {
  return scope !== "all";
}

/** The column each kind's records are named by: what basic text looks in. */
export const NAME_COLUMNS: Record<SearchKind, string> = {
  artist: "name",
  album: "title",
  track: "title",
};

/** Whether `text` searches for anything: nothing's been typed but blanks
 * searches for nothing at all rather than listing everything. */
export function searchesFor(text: string): boolean {
  return text.trim() !== "";
}

/** The filter a search of `kind` for `text` compiles. Basic text is a
 * condition on the kind's name for each word, so every word must be in it:
 * `title:"dark" title:"side"`. Querydown is read as it's written. Empty when
 * nothing's been typed but blanks. */
export function searchFilter(
  kind: SearchKind,
  text: string,
  strategy: FilterStrategy = "basic_text",
): string {
  if (strategy === "querydown") return text.trim();
  return text
    .split(/\s+/)
    .filter((word) => word !== "")
    .map((word) => `${NAME_COLUMNS[kind]}:${quoteValue(word)}`)
    .join(" ");
}

/** `query`, compiled as a search in `strategy` is: Querydown under the
 * prelude (`definitions`), basic text under none. */
export function underSearchDefinitions(
  query: RecordQuery,
  strategy: FilterStrategy,
  definitions: string,
): RecordQuery {
  return strategy === "querydown"
    ? underDefinitions(query, definitions)
    : query;
}

/** The filter a query tab finds a search's results with: the search's own,
 * which names the columns it looks in, with no presets, so the tab (under the
 * prelude, as every query is) finds exactly what the search did. It's
 * Querydown either way: as basic text under the prelude it would go through
 * the table's text search. */
export function searchTabFilter(
  kind: SearchKind,
  text: string,
  strategy: FilterStrategy,
): FilterParts {
  return { custom: searchFilter(kind, text, strategy), presets: [] };
}

/** The name of the tab a search's results open in: `Tracks matching "rain"`. */
export function searchTabName(kind: SearchKind, text: string): string {
  return `${KIND_HEADINGS[kind]} matching "${text.trim().replace(/\s+/g, " ")}"`;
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
