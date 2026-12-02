import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentRow, FoundCover } from "api-client";

// The "Find cover art" dialog's store side: which records it's on, the
// channels, and the search, album by album. The server's search is
// `backend/src/covers.rs`'s; here it's answered by a stand-in.

vi.mock("api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("api-client")>();
  return { ...actual, albumFindCover: vi.fn() };
});
// The albums' covers as the dialog opens, by album id: none, unless a test
// gives them one.
const covers = new Map<string, string>();
vi.mock("../../api/album", () => ({
  fetchAlbumSummaries: vi.fn((ids: string[]) =>
    Promise.resolve(
      new Map(
        ids.map((id) => [
          id,
          { title: `Title of ${id}`, cover: covers.get(id) ?? null },
        ]),
      ),
    ),
  ),
}));
vi.mock("../../api/track", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/track")>();
  return { ...actual, fetchTrackMetadata: vi.fn(() => Promise.resolve(null)) };
});

import { albumFindCover } from "api-client";
import { createAppStore, type AppStoreBundle } from "./index";
import { fakeEnv } from "./testEnv";
import { coverSearchAlbums, type RecordRef } from "./state";

const album = (id: string): RecordRef => ({
  table: "album",
  key: [{ column: "id", value: id }],
});

const row = (id: string): AttachmentRow => ({
  id,
  mime: "image/jpeg",
  size: 1000,
  width: 600,
  height: 600,
  added: "2026-01-15 12:00:00",
});

describe("finding cover art", () => {
  let bundle: AppStoreBundle;
  const state = () => bundle.store.getState();
  const statuses = () => state().coverSearch!.albums.map((a) => a.status);

  /** Opens the dialog on `records` and waits for their titles and covers. */
  const open = async (records: RecordRef[]) => {
    bundle.actions.requestFindCover("tab", records);
    await vi.waitFor(() => expect(state().coverSearch!.loaded).toBe(true));
  };

  beforeEach(() => {
    vi.mocked(albumFindCover).mockReset();
    covers.clear();
    bundle = createAppStore(fakeEnv());
  });

  it("opens on the albums among the records, every channel checked", async () => {
    bundle.actions.requestFindCover("tab", [
      album("a1"),
      { table: "track", key: [{ column: "id", value: "t1" }] },
      album("a2"),
      album("a1"),
    ]);
    const search = state().coverSearch!;
    expect(search.albums.map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(search).toMatchObject({
      folder: true,
      trackMetadata: true,
      refetch: false,
      loaded: false,
      phase: "choosing",
    });
    await vi.waitFor(() =>
      expect(state().coverSearch!.albums[0].title).toBe("Title of a1"),
    );

    // No albums, no dialog.
    bundle.actions.closeCoverSearch();
    bundle.actions.requestFindCover("tab", []);
    expect(state().coverSearch).toBeNull();
  });

  it("searches each album in turn where the channels say", async () => {
    const answers: Record<string, FoundCover | Error> = {
      a1: { cover: row("c1"), source: "folder", unchanged: false },
      a2: { cover: null, source: null, unchanged: false },
      a3: { cover: row("c3"), source: "trackMetadata", unchanged: true },
      a4: new Error("no album a4"),
    };
    vi.mocked(albumFindCover).mockImplementation(({ albumId }) => {
      const answer = answers[albumId];
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(answer);
    });
    await open(["a1", "a2", "a3", "a4"].map(album));
    bundle.actions.setCoverSearchChannel("folder", false);

    await bundle.actions.startCoverSearch();

    expect(vi.mocked(albumFindCover).mock.calls.map(([p]) => p)).toEqual(
      ["a1", "a2", "a3", "a4"].map((albumId) => ({
        albumId,
        folder: false,
        trackMetadata: true,
      })),
    );
    expect(state().coverSearch!.phase).toBe("done");
    expect(statuses()).toEqual(["found", "notFound", "unchanged", "failed"]);
    expect(state().coverSearch!.albums[0].cover?.id).toBe("c1");
    expect(state().coverSearch!.albums[3].error).toBe("no album a4");
  });

  it("won't search with no channel checked, nor change them once searching", async () => {
    await open([album("a1")]);
    bundle.actions.setCoverSearchChannel("folder", false);
    bundle.actions.setCoverSearchChannel("trackMetadata", false);
    await bundle.actions.startCoverSearch();
    expect(albumFindCover).not.toHaveBeenCalled();
    expect(state().coverSearch!.phase).toBe("choosing");

    bundle.actions.setCoverSearchChannel("folder", true);
    vi.mocked(albumFindCover).mockResolvedValue({
      cover: null,
      source: null,
      unchanged: false,
    });
    await bundle.actions.startCoverSearch();
    bundle.actions.setCoverSearchChannel("trackMetadata", true);
    expect(state().coverSearch!.trackMetadata).toBe(false);
  });

  it("stops after the album it's on when the dialog closes", async () => {
    let answer: (found: FoundCover) => void = () => {};
    vi.mocked(albumFindCover).mockImplementation(
      () => new Promise((resolve) => (answer = resolve)),
    );
    await open([album("a1"), album("a2")]);
    const searching = bundle.actions.startCoverSearch();
    expect(statuses()).toEqual(["searching", "waiting"]);

    bundle.actions.closeCoverSearch();
    answer({ cover: row("c1"), source: "folder", unchanged: false });
    await searching;

    expect(albumFindCover).toHaveBeenCalledTimes(1);
    expect(state().coverSearch).toBeNull();
    // What it wrote before it stopped still gets shown.
    expect(state().coverWrites).toBe(1);
  });

  it("leaves out the albums that have a cover, unless it re-fetches them", async () => {
    covers.set("a1", "old1");
    covers.set("a3", "old3");
    vi.mocked(albumFindCover).mockResolvedValue({
      cover: null,
      source: null,
      unchanged: false,
    });
    await open(["a1", "a2", "a3"].map(album));
    const search = () => state().coverSearch!;
    expect(search().albums.map((a) => a.current)).toEqual([
      "old1",
      null,
      "old3",
    ]);
    expect(coverSearchAlbums(search()).map((a) => a.id)).toEqual(["a2"]);
    bundle.actions.setCoverSearchRefetch(true);
    expect(coverSearchAlbums(search()).map((a) => a.id)).toEqual([
      "a1",
      "a2",
      "a3",
    ]);
    bundle.actions.setCoverSearchRefetch(false);

    await bundle.actions.startCoverSearch();
    expect(
      vi.mocked(albumFindCover).mock.calls.map(([p]) => p.albumId),
    ).toEqual(["a2"]);
    // Found nothing new: nothing to show again.
    expect(state().coverWrites).toBe(0);
    // Fixed once searching.
    bundle.actions.setCoverSearchRefetch(true);
    expect(search().refetch).toBe(false);
  });

  it("has nothing to search when every album has a cover", async () => {
    covers.set("a1", "old1");
    await open([album("a1")]);
    expect(coverSearchAlbums(state().coverSearch!)).toEqual([]);
    await bundle.actions.startCoverSearch();
    expect(albumFindCover).not.toHaveBeenCalled();
    expect(state().coverSearch!.phase).toBe("choosing");
  });

  it("re-fetches a cover, and tells the record editors once it's written", async () => {
    covers.set("a1", "old1");
    vi.mocked(albumFindCover).mockResolvedValue({
      cover: row("new1"),
      source: "folder",
      unchanged: false,
    });
    await open([album("a1")]);
    bundle.actions.setCoverSearchRefetch(true);
    await bundle.actions.startCoverSearch();
    expect(statuses()).toEqual(["found"]);
    expect(state().coverWrites).toBe(1);
    // Still open, saying how it went.
    expect(state().coverSearch!.phase).toBe("done");
  });
});
