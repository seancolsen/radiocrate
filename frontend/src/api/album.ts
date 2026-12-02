// Album-level reads for the "Find cover art" dialog.

import { runSql, stringifyArrowValue } from "./query";

/** Escapes a value for embedding in a single-quoted SQL literal. */
function sqlLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

/** The titles of the albums `ids`, by id. An id that matches no album is
 * left out; an album with no title maps to `null`. */
export async function fetchAlbumTitles(
  ids: readonly string[],
): Promise<Map<string, string | null>> {
  const titles = new Map<string, string | null>();
  if (ids.length === 0) return titles;
  const list = ids
    .map((id) => `TRY_CAST('${sqlLiteral(id)}' as UUID)`)
    .join(", ");
  const table = await runSql(
    `select id::text as id, title from album where id in (${list});`,
  );
  for (const row of table) {
    const id: unknown = row["id"];
    const title: unknown = row["title"];
    if (id == null) continue;
    titles.set(
      stringifyArrowValue(id),
      title == null ? null : stringifyArrowValue(title),
    );
  }
  return titles;
}
