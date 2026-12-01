// The ways from some records to the records they lead to, each opening those
// records in a query tab of its own: an album's tracks, an artist's tracks or
// albums.
//
// The "Show tracks" and "Show albums" actions take them (`record/actions.ts`),
// and so does opening a row (double click, Enter); all of them run through
// `AppActions.navigateRecords`, so a way does the same thing wherever it's
// taken.
//
// Pure: a table name in, the way out of it out.

/** One way from a table's records to others. */
export type RecordNavigationId =
  "album_tracks" | "artist_tracks" | "artist_albums";

/** What opening a record of `table` does, when it's one of these ways: an
 * album opens onto its tracks, and an artist onto their albums. `undefined` for
 * any other table — a track row plays its track instead. */
export function openNavigationFor(
  table: string | undefined,
): RecordNavigationId | undefined {
  switch (table) {
    case "album":
      return "album_tracks";
    case "artist":
      return "artist_albums";
    default:
      return undefined;
  }
}
