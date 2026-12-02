import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AttachmentRow, FoundCover } from "api-client";

// The "Find cover art" dialog's store side: which records it's on, the
// channels, and the search, album by album. The server's search is
// `backend/src/covers.rs`'s; here it's answered by a stand-in.

vi.mock("api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("api-client")>();
  return { ...actual, albumFindCover: vi.fn() };
});
vi.mock("../../api/album", () => ({
  fetchAlbumTitles: vi.fn((ids: string[]) =>
    Promise.resolve(new Map(ids.map((id) => [id, `Title of ${id}`]))),
  ),
}));
vi.mock("../../api/track", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/track")>();
  return { ...actual, fetchTrackMetadata: vi.fn(() => Promise.resolve(null)) };
});

import { albumFindCover } from "api-client";
import { createAppStore, type AppStoreBundle } from "./index";
import { fakeEnv } from "./testEnv";
import type { RecordRef } from "./state";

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

  beforeEach(() => {
    vi.mocked(albumFindCover).mockReset();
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
    bundle.actions.requestFindCover("tab", ["a1", "a2", "a3", "a4"].map(album));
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
    bundle.actions.requestFindCover("tab", [album("a1")]);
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
    bundle.actions.requestFindCover("tab", [album("a1"), album("a2")]);
    const searching = bundle.actions.startCoverSearch();
    expect(statuses()).toEqual(["searching", "waiting"]);

    bundle.actions.closeCoverSearch();
    answer({ cover: row("c1"), source: "folder", unchanged: false });
    await searching;

    expect(albumFindCover).toHaveBeenCalledTimes(1);
    expect(state().coverSearch).toBeNull();
  });
});
