import { describe, expect, it, vi } from "vitest";
import type { RecordRef } from "../stores/app/state";
import {
  actionCommand,
  actionLabel,
  fieldHasActions,
  listActions,
  recordAction,
  searchActions,
  type ActionHandlers,
  type ActionListing,
  type ActionPlace,
  type ActionTarget,
} from "./actions";

const record = (table: string, id: string): RecordRef => ({
  table,
  key: [{ column: "id", value: id }],
});

/** Each offered action's label, as a menu shows them: custom, then common. */
function labels(listing: ActionListing): string[][] {
  const named = (offered: ActionListing["custom"]) =>
    offered.map(({ action, target }) =>
      actionLabel(action, target.table, listing.qualified),
    );
  return [named(listing.custom), named(listing.common)];
}

function list(
  place: ActionPlace,
  ...groups: { table: string; records: RecordRef[] }[]
): ActionListing {
  return listActions({ tabId: "tab", place, groups });
}

function handlers(): ActionHandlers {
  return {
    playRow: vi.fn(),
    playTrackAlone: vi.fn(),
    queueRows: vi.fn(),
    queueTracks: vi.fn(),
    unqueueRows: vi.fn(),
    unqueueTracks: vi.fn(),
    requestRate: vi.fn(),
    requestFindCover: vi.fn(),
    requestAddToPlaylist: vi.fn(),
    requestAddTracksToPlaylist: vi.fn(),
    navigateRecords: vi.fn(),
    openRecordEditor: vi.fn(),
    pushRecordEditor: vi.fn(),
    requestRecordDelete: vi.fn(),
  };
}

describe("listActions", () => {
  it("lists a track's custom actions, then the common ones, in order", () => {
    const listing = list("results", {
      table: "track",
      records: [record("track", "t1")],
    });
    expect(labels(listing)).toEqual([
      ["Play", "Queue", "Rate…", "Add to playlist…"],
      ["Edit", "Delete…"],
    ]);
  });

  it("lists an artist's and an album's own actions", () => {
    expect(
      labels(
        list("results", { table: "artist", records: [record("artist", "a")] }),
      ),
    ).toEqual([
      ["Show albums", "Show tracks"],
      ["Edit", "Delete…"],
    ]);
    expect(
      labels(
        list("results", { table: "album", records: [record("album", "b")] }),
      ),
    ).toEqual([
      ["Show tracks", "Find cover art…"],
      ["Edit", "Delete…"],
    ]);
  });

  it("offers a table with no custom actions only the common ones", () => {
    expect(
      labels(list("results", { table: "tag", records: [record("tag", "x")] })),
    ).toEqual([[], ["Edit", "Delete…"]]);
  });

  it("names each action's table when the records span several", () => {
    const listing = list(
      "results",
      { table: "track", records: [record("track", "t1")] },
      { table: "album", records: [record("album", "b")] },
    );
    expect(listing.qualified).toBe(true);
    expect(labels(listing)).toEqual([
      [
        "Play track",
        "Queue track",
        "Rate track…",
        "Add track to playlist…",
        "Show album tracks",
        "Find album cover art…",
      ],
      ["Edit track", "Edit album", "Delete track…", "Delete album…"],
    ]);
  });

  it("leaves out an action that acts on one record when there are several", () => {
    const listing = list("results", {
      table: "track",
      records: [record("track", "t1"), record("track", "t2")],
    });
    expect(labels(listing)[0]).toEqual(["Queue", "Rate…", "Add to playlist…"]);
  });

  it("offers each action only where it belongs", () => {
    const track = { table: "track", records: [record("track", "t1")] };
    // The editor is already on its records, so it doesn't offer to edit them.
    expect(labels(list("editor", track))[1]).toEqual(["Delete…"]);
    // Records a row leads to, and records embedded in the editor, aren't
    // deleted from there.
    expect(labels(list("related", track))[1]).toEqual(["Edit"]);
    expect(labels(list("embedded", track))[1]).toEqual(["Edit"]);
    // The search offers no common actions, and only some custom ones.
    expect(labels(list("search", track))).toEqual([["Play", "Queue"], []]);
  });

  it("puts the custom actions on the records a join stands for", () => {
    const listing = listActions({
      tabId: "tab",
      place: "embedded",
      groups: [{ table: "credit", records: [record("credit", "c")] }],
      customGroups: [{ table: "artist", records: [record("artist", "a")] }],
    });
    expect(labels(listing)).toEqual([
      ["Show artist albums", "Show artist tracks"],
      ["Edit credit"],
    ]);
  });
});

describe("searchActions", () => {
  it("offers what each kind of result can do", () => {
    const ids = (table: string) => searchActions(table).map((a) => a.id);
    expect(ids("track")).toEqual(["track.play", "track.queue"]);
    expect(ids("artist")).toEqual(["artist.show_albums", "artist.show_tracks"]);
    expect(ids("album")).toEqual(["album.show_tracks"]);
  });
});

describe("actions", () => {
  const target = (over: Partial<ActionTarget>): ActionTarget => ({
    tabId: "tab",
    place: "results",
    table: "track",
    records: [record("track", "t1")],
    ...over,
  });

  it("play and queue a track from its row, or by its id", () => {
    const h = handlers();
    recordAction("track.play").run(target({ rows: [4] }), h);
    expect(h.playRow).toHaveBeenCalledWith("tab", 4);
    recordAction("track.play").run(target({ place: "search" }), h);
    expect(h.playTrackAlone).toHaveBeenCalledWith("t1");
    recordAction("track.queue").run(target({ rows: [4] }), h);
    expect(h.queueRows).toHaveBeenCalledWith("tab", [4], "last");
    recordAction("track.queue").run(target({ place: "embedded" }), h);
    expect(h.queueTracks).toHaveBeenCalledWith(["t1"], "last");
  });

  it("finds cover art for any number of albums, in a dialog", () => {
    const h = handlers();
    const albums = [record("album", "a1"), record("album", "a2")];
    const find = recordAction("album.find_cover");
    find.run(target({ table: "album", records: albums }), h);
    expect(h.requestFindCover).toHaveBeenCalledWith("tab", albums);
    expect(actionLabel(find, "album", false)).toBe("Find cover art…");
    expect(actionLabel(find, "album", true)).toBe("Find album cover art…");
    const listing = list("results", { table: "album", records: albums });
    expect(labels(listing)[0]).toContain("Find cover art…");
  });

  it("offers an action on the fields it names, and nothing else there", () => {
    const albums = [record("album", "a1"), record("album", "a2")];
    const at = (field: string) =>
      labels(
        listActions({
          tabId: "tab",
          place: "field",
          field,
          groups: [{ table: "album", records: albums }],
        }),
      );
    expect(at("cover")).toEqual([["Find cover art…"], []]);
    expect(at("title")).toEqual([[], []]);
    expect(fieldHasActions("album", "cover")).toBe(true);
    expect(fieldHasActions("album", "title")).toBe(false);
    expect(fieldHasActions("track", "cover")).toBe(false);
  });

  it("edits a row's records in the editor, and an embedded one on top of it", () => {
    const h = handlers();
    recordAction("edit").run(target({}), h);
    expect(h.openRecordEditor).toHaveBeenCalled();
    recordAction("edit").run(target({ place: "embedded" }), h);
    expect(h.pushRecordEditor).toHaveBeenCalled();
  });

  it("queues ahead of or behind what's queued, or takes the tracks out", () => {
    const queue = recordAction("track.queue");
    const variants = (queued: string[]) =>
      queue.variants!(target({}), { queued }).map(
        (v) => v.label ?? actionLabel(queue, "track", false),
      );
    expect(variants([])).toEqual(["Queue"]);
    expect(variants(["x", "y"])).toEqual([
      "Queue next",
      "Queue after 2 queued tracks",
    ]);
    expect(variants(["x", "t1"])).toEqual([
      "Queue next",
      "Queue after 1 queued track",
      "Remove from queue",
    ]);
    expect(variants(["t1"])).toEqual(["Remove from queue"]);
  });

  it("names the selection's command only on the selection's records", () => {
    const remove = recordAction("delete");
    expect(actionCommand(remove.command, remove, target({}))).toBeUndefined();
    expect(
      actionCommand(remove.command, remove, target({ selection: "member" })),
    ).toBeUndefined();
    expect(
      actionCommand(remove.command, remove, target({ selection: "lead" })),
    ).toBe("records.delete_selected");
    const queue = recordAction("track.queue");
    expect(
      actionCommand(queue.command, queue, target({ selection: "member" })),
    ).toBe("queue.add_selected");
  });
});
