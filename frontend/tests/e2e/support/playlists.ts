// Playlists, arranged through the API as the app itself makes them, and read
// back from a playlist's page.

import type { BuiltInPresetDefault, Preset } from "api-client";
import { withBuiltInPresets } from "../../../src/query/builtIns/presets";
import type { Api, Db } from "./api";
import type { App } from "./app";
import { E2E_NOW } from "./paths";
import {
  newPlaylistDefinition,
  playlistDefinitionToStored,
} from "../../../src/query/playlist";
import {
  createPlaylistWrites,
  toDmlRequest,
} from "../../../src/query/playlistEntries";

/** The ids of the tracks titled `titles`, in that order. */
export async function trackIds(
  db: Db,
  titles: readonly string[],
): Promise<string[]> {
  const list = titles.map((t) => `'${t.replace(/'/g, "''")}'`).join(", ");
  const rows = await db.query(
    `select id::text as id, title from track where title in (${list})`,
  );
  return titles.map((title) => {
    const row = rows.find((r) => r.title === title);
    if (!row) throw new Error(`No track is titled "${title}"`);
    return String(row.id);
  });
}

/** Saves a playlist named `name` at the top of the explorer, holding the tracks
 * titled `titles` in that order (positions 1…n), as the app itself would
 * create it. */
export async function arrangePlaylist(
  api: Api,
  db: Db,
  name: string,
  titles: readonly string[],
): Promise<void> {
  // The presets as the app has them: the user's and its own built-ins.
  const presets = withBuiltInPresets(
    await api.rpc<Preset[]>("preset.list"),
    Object.fromEntries(
      (
        await api.rpc<BuiltInPresetDefault[]>("preset.built_in_default.list")
      ).map((c) => [c.id, c.isDefault]),
    ),
  );
  const top = await db.value(
    "select coalesce(min(position), 1) - 1 from app.source where source_folder is null",
  );
  const tracks = await trackIds(db, titles);
  await api.rpc(
    "dml",
    toDmlRequest(
      createPlaylistWrites(
        {
          sourceId: crypto.randomUUID(),
          playlistId: crypto.randomUUID(),
          name,
          createdAt: Math.floor(E2E_NOW.getTime() / 1000),
          folder: null,
          position: Number(top),
          definition: playlistDefinitionToStored(
            newPlaylistDefinition(presets),
          ),
        },
        tracks.map((track, i) => ({ track, position: i + 1 })),
        () => crypto.randomUUID(),
      ),
    ),
  );
}

/** The titles the active tab's rows show, in order. */
export async function titles(
  app: App,
  of: readonly string[],
): Promise<string[]> {
  const lines = (await app.grid.text()).trimEnd().split("\n");
  return lines.map((line) => {
    const title = line.split("\t").find((cell) => of.includes(cell));
    return title ?? `?? ${line}`;
  });
}
