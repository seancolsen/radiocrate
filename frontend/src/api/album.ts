// Album-level reads for the "Find cover art" dialog.

import { runSql, stringifyArrowValue } from "./query";

/** Escapes a value for embedding in a single-quoted SQL literal. */
function sqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

/** What the dialog shows of an album before its search. */
export interface AlbumSummary {
  /** `null` when it has none. */
  title: string | null;
  /** Its cover's attachment id, or `null` when it has none. */
  cover: string | null;
}

/** The titles and covers of the albums `ids`, by id. An id that matches no
 * album is left out. */
export async function fetchAlbumSummaries(
  ids: readonly string[],
): Promise<Map<string, AlbumSummary>> {
  const albums = new Map<string, AlbumSummary>();
  if (ids.length === 0) return albums;
  const list = ids
    .map((id) => `TRY_CAST('${sqlLiteral(id)}' as UUID)`)
    .join(", ");
  const table = await runSql(
    `select id::text as id, title, cover::text as cover ` +
      `from album where id in (${list});`,
  );
  const text = (value: unknown) =>
    value == null || value === "" ? null : stringifyArrowValue(value);
  for (const row of table) {
    const id: unknown = row["id"];
    if (id == null) continue;
    albums.set(stringifyArrowValue(id), {
      title: text(row["title"]),
      cover: text(row["cover"]),
    });
  }
  return albums;
}
