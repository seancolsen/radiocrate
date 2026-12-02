import { beforeEach, describe, expect, it, vi } from "vitest";

// The timeline manager's store side: opening it on the playing track, what
// playback does while it's open, editing the tracks, and saving them. The
// rules for where a marker can go are `audio/timeline.test.ts`'s; the engine's
// own part is `audio/engine.test.ts`'s. Here the engine is a stand-in, and so
// is the database.

vi.mock("api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("api-client")>();
  return { ...actual, dml: vi.fn(() => Promise.resolve({})) };
});
vi.mock("../../api/track", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/track")>();
  return { ...actual, fetchTrackMetadata: vi.fn(() => Promise.resolve(null)) };
});
vi.mock("../../api/timeline", () => ({
  fetchTrackRegions: vi.fn(() => Promise.resolve(new Map())),
  fetchFileTimeline: vi.fn(),
  fetchTrackSources: vi.fn(() => Promise.resolve(new Map())),
}));
vi.mock("../../api/query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/query")>();
  return { ...actual, runSql: vi.fn(() => Promise.resolve({})) };
});
vi.mock("../../query/querydown", () => ({
  querydownReady: vi.fn(() => Promise.resolve()),
  querydownLoaded: vi.fn(() => true),
}));

import { dml } from "api-client";
import {
  fetchFileTimeline,
  fetchTrackRegions,
  fetchTrackSources,
} from "../../api/timeline";
import { fetchTrackMetadata } from "../../api/track";
import type { TrackRegion } from "../../audio/engine";
import type { TimelineTrack } from "../../audio/timeline";
import { createAppStore, type AppStoreBundle } from "./index";
import { fakeEnv, FakePlayer } from "./testEnv";

function track(
  id: string,
  start: number | null,
  end: number | null,
  more: Partial<TimelineTrack> = {},
): TimelineTrack {
  return {
    id,
    added: false,
    copyOf: null,
    splitFrom: null,
    title: id.toUpperCase(),
    trackNumber: "",
    start,
    end,
    ...more,
  };
}

/** Lets pending promise callbacks run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the timeline manager", () => {
  let bundle: AppStoreBundle;
  let player: FakePlayer;
  let regionOf: (id: string) => TrackRegion | undefined;
  const state = () => bundle.store.getState();
  const timeline = () => state().timeline!;

  /** Has the database hold `tracks` on a five-minute file. */
  const fileHolds = (tracks: TimelineTrack[]) =>
    vi.mocked(fetchFileTimeline).mockResolvedValue({
      file: { id: "file-1", path: "./Album/Side A.flac", duration: 300 },
      tracks,
    });

  /** Plays track `id` and opens the timeline manager on it. */
  const open = async (id = "a") => {
    bundle.actions.playTrackAlone(id);
    bundle.actions.openTimeline();
    await settle();
  };

  beforeEach(() => {
    vi.mocked(dml).mockReset();
    vi.mocked(dml).mockResolvedValue({});
    vi.mocked(fetchTrackRegions).mockReset();
    vi.mocked(fetchTrackRegions).mockResolvedValue(new Map());
    vi.mocked(fetchTrackSources).mockReset();
    vi.mocked(fetchTrackSources).mockResolvedValue(new Map());
    vi.mocked(fetchFileTimeline).mockReset();
    fileHolds([track("a", null, null, { trackNumber: "12" })]);
    let ids = 0;
    vi.stubGlobal("crypto", { randomUUID: () => `new-${++ids}` });
    bundle = createAppStore(
      fakeEnv({
        createPlayer: (events, _quality, _logger, regions) => {
          regionOf = regions;
          return (player = new FakePlayer(events));
        },
      }),
    );
  });

  it("does nothing with no track playing", () => {
    bundle.actions.openTimeline();
    expect(state().timeline).toBeNull();
  });

  it("opens on the playing track's file, with that track selected", async () => {
    fileHolds([track("a", null, 100), track("b", 100, null)]);
    bundle.actions.playTrackAlone("b");
    bundle.actions.openTimeline();
    expect(timeline()).toMatchObject({ trackId: "b", status: "loading" });
    await settle();
    expect(timeline()).toMatchObject({
      status: "ready",
      selected: "b",
      file: { id: "file-1", duration: 300 },
    });
    expect(timeline().tracks.map((t) => t.id)).toEqual(["a", "b"]);
    expect(timeline().saved).toBe(timeline().tracks);
  });

  it("keeps the track playing, over its whole file", async () => {
    bundle.actions.playTrackAlone("a");
    expect(player.isPlaying).toBe(true);
    bundle.actions.openTimeline();
    expect(player.inspecting).toBe(true);
    expect(player.isPlaying).toBe(true);
    expect(player.current).toBe("a");
    expect(state().playback.playing).toBe(true);
  });

  it("gives playback back, still going, when it closes", async () => {
    await open();
    bundle.actions.closeTimeline();
    expect(state().timeline).toBeNull();
    expect(player.inspecting).toBe(false);
    expect(player.isPlaying).toBe(true);
    expect(state().currentTrack?.id).toBe("a");
  });

  it("says so when the file's tracks can't be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(fetchFileTimeline).mockRejectedValue(new Error("500"));
    await open();
    expect(timeline()).toMatchObject({
      status: "error",
      error: "The file's tracks couldn't be loaded",
    });
  });

  it("drops an answer that lands after it was closed", async () => {
    bundle.actions.playTrackAlone("a");
    bundle.actions.openTimeline();
    bundle.actions.closeTimeline();
    await settle();
    expect(state().timeline).toBeNull();
  });

  describe("while it's open", () => {
    it("stops at the end of the file: no next track, and no play logged", async () => {
      bundle.actions.playTrackAlone("a");
      player.queue = ["z"];
      bundle.actions.openTimeline();
      await settle();
      player.end();
      await settle();
      expect(state().currentTrack?.id).toBe("a");
      expect(state().timeline).not.toBeNull();
      expect(state().playback.playing).toBe(false);
      expect(vi.mocked(dml)).not.toHaveBeenCalled();
    });

    it("leaves next and previous alone", async () => {
      bundle.actions.playTrackAlone("a");
      player.queue = ["z"];
      bundle.actions.openTimeline();
      bundle.actions.skipNext();
      expect(state().currentTrack?.id).toBe("a");
      expect(player.current).toBe("a");
    });

    it("stops at the selected track's end marker, wherever it's moved", async () => {
      fileHolds([track("a", null, 100), track("b", 100, 250)]);
      await open();
      expect(player.stopMarker).toBe(100);
      bundle.actions.setTimelineMarker("a", "end", 80);
      expect(player.stopMarker).toBe(80);
      bundle.actions.selectTimelineTrack("b");
      expect(player.stopMarker).toBe(250);
      // A track that runs to the end of the file has only the file's end.
      bundle.actions.resetTimelineMarker("b", "end");
      expect(player.stopMarker).toBeNull();
      bundle.actions.selectTimelineTrack("a");
      bundle.actions.closeTimeline();
      expect(player.stopMarker).toBeNull();
    });

    it("goes when another track is played", async () => {
      await open();
      bundle.actions.playTrackAlone("z");
      expect(state().timeline).toBeNull();
      expect(state().currentTrack?.id).toBe("z");
    });

    it("goes when playback is closed", async () => {
      await open();
      bundle.actions.stopPlayback();
      expect(state().timeline).toBeNull();
      expect(state().currentTrack).toBeNull();
    });
  });

  describe("editing", () => {
    it("moves a marker, within what the other tracks allow", async () => {
      fileHolds([track("a", null, 100), track("b", 100, null)]);
      await open();
      bundle.actions.setTimelineMarker("a", "start", 12.5);
      bundle.actions.setTimelineMarker("a", "end", 150);
      expect(timeline().tracks[0]).toMatchObject({ start: 12.5, end: 100 });
      // What was read from the library is still what it was.
      expect(timeline().saved[0]).toMatchObject({ start: null, end: 100 });
    });

    it("clears a marker", async () => {
      fileHolds([track("a", 20, 280)]);
      await open();
      bundle.actions.resetTimelineMarker("a", "start");
      bundle.actions.resetTimelineMarker("a", "end");
      expect(timeline().tracks[0]).toMatchObject({ start: null, end: null });
    });

    it("cuts a track in two at a position, and selects the new one", async () => {
      await open();
      bundle.actions.addTimelineTrack(140);
      expect(timeline().tracks).toHaveLength(2);
      expect(timeline().tracks[1]).toMatchObject({
        id: "new-1",
        added: true,
        start: 140,
        trackNumber: "12.1",
      });
      expect(timeline().selected).toBe("new-1");
    });

    it("takes a new track back, selecting the one it was cut from", async () => {
      await open();
      bundle.actions.addTimelineTrack(140);
      bundle.actions.removeTimelineTrack("new-1");
      expect(timeline().tracks).toEqual(timeline().saved);
      expect(timeline().selected).toBe("a");
    });

    it("edits a title and a track number", async () => {
      await open();
      bundle.actions.setTimelineTitle("a", "Intro");
      bundle.actions.setTimelineTrackNumber("a", "12.");
      expect(timeline().tracks[0]).toMatchObject({
        title: "Intro",
        trackNumber: "12.",
      });
    });

    it("selects only a track that's on the file", async () => {
      fileHolds([track("a", null, 100), track("b", 100, null)]);
      await open();
      bundle.actions.selectTimelineTrack("b");
      expect(timeline().selected).toBe("b");
      bundle.actions.selectTimelineTrack("nope");
      expect(timeline().selected).toBe("b");
    });
  });

  describe("saving", () => {
    it("writes the changes in one request, then closes", async () => {
      vi.mocked(fetchTrackSources).mockResolvedValue(
        new Map([
          [
            "a",
            {
              album: "album-1",
              discNumber: 1,
              credits: [{ artist: "artist-1", order: 1, role: null }],
            },
          ],
        ]),
      );
      await open();
      bundle.actions.addTimelineTrack(140);
      bundle.actions.setTimelineTitle("new-1", "Hidden track");
      await bundle.actions.saveTimeline();

      expect(vi.mocked(fetchTrackSources)).toHaveBeenCalledWith(["a"]);
      expect(vi.mocked(dml)).toHaveBeenCalledTimes(1);
      const { operations } = vi.mocked(dml).mock.calls[0]![0];
      expect(operations.map((op) => op.id)).toEqual([
        "update:a",
        "insert:new-1",
        "credit:new-1:0",
      ]);
      expect(operations[1]).toMatchObject({
        table: "track",
        values: {
          id: "new-1",
          file: "file-1",
          title: "Hidden track",
          album: "album-1",
          start_position: "140 seconds",
        },
      });
      expect(state().timeline).toBeNull();
      expect(player.inspecting).toBe(false);
      expect(state().toast?.text).toBe("Timeline saved, with 1 new track");
    });

    it("has the engine play by the new markers from then on", async () => {
      await open();
      bundle.actions.setTimelineMarker("a", "start", 30);
      bundle.actions.addTimelineTrack(140);
      expect(regionOf("a")).toBeUndefined();
      const before = player.regionChanges;
      await bundle.actions.saveTimeline();
      expect(regionOf("a")).toEqual({ file: "file-1", start: 30, end: 140 });
      expect(regionOf("new-1")).toEqual({
        file: "file-1",
        start: 140,
        end: null,
      });
      expect(player.regionChanges).toBeGreaterThan(before);
    });

    it("forgets a track's stretch once its markers are cleared", async () => {
      vi.mocked(fetchTrackRegions).mockResolvedValue(
        new Map([["a", { file: "file-1", start: 20, end: 280 }]]),
      );
      fileHolds([track("a", 20, 280)]);
      await open();
      expect(regionOf("a")).toEqual({ file: "file-1", start: 20, end: 280 });
      bundle.actions.resetTimelineMarker("a", "start");
      bundle.actions.resetTimelineMarker("a", "end");
      await bundle.actions.saveTimeline();
      expect(regionOf("a")).toBeUndefined();
    });

    it("reads the playing track's title again", async () => {
      await open();
      vi.mocked(fetchTrackMetadata).mockClear();
      bundle.actions.setTimelineTitle("a", "Renamed");
      await bundle.actions.saveTimeline();
      expect(vi.mocked(fetchTrackMetadata)).toHaveBeenCalledWith("a");
    });

    it("just closes when nothing changed", async () => {
      await open();
      await bundle.actions.saveTimeline();
      expect(vi.mocked(dml)).not.toHaveBeenCalled();
      expect(state().timeline).toBeNull();
    });

    it("won't save a track with no title", async () => {
      await open();
      bundle.actions.setTimelineTitle("a", " ");
      await bundle.actions.saveTimeline();
      expect(vi.mocked(dml)).not.toHaveBeenCalled();
      expect(state().timeline).not.toBeNull();
    });

    it("stays open, saying why, when the save fails", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.mocked(dml).mockRejectedValue(new Error("track is locked"));
      await open();
      bundle.actions.setTimelineMarker("a", "start", 30);
      await bundle.actions.saveTimeline();
      expect(timeline()).toMatchObject({
        saving: false,
        error: "Couldn't save: track is locked",
      });
      expect(timeline().tracks[0]!.start).toBe(30);
      expect(player.inspecting).toBe(true);
      expect(regionOf("a")).toBeUndefined();
      // The next edit clears the message.
      bundle.actions.setTimelineMarker("a", "start", 31);
      expect(timeline().error).toBeNull();
    });
  });

  describe("the tracks' stretches", () => {
    it("are read for the engine, which is told when they change", async () => {
      vi.mocked(fetchTrackRegions).mockResolvedValue(
        new Map([["a", { file: "file-1", start: 20, end: 280 }]]),
      );
      bundle.actions.playTrackAlone("a");
      const before = player.regionChanges;
      await settle();
      expect(regionOf("a")).toEqual({ file: "file-1", start: 20, end: 280 });
      expect(player.regionChanges).toBe(before + 1);
      // Read again and found the same: nothing to tell.
      await bundle.actions.loadTrackRegions();
      expect(player.regionChanges).toBe(before + 1);
    });

    it("follow what the playing track's own read says", async () => {
      vi.mocked(fetchTrackMetadata).mockResolvedValue({
        title: "A",
        artists: [],
        cover: null,
        album: null,
        duration: 300,
        region: { file: "file-1", start: 5, end: null },
      });
      bundle.actions.playTrackAlone("a");
      await settle();
      expect(regionOf("a")).toEqual({ file: "file-1", start: 5, end: null });
    });

    it("keep the last read when a read fails", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.mocked(fetchTrackRegions).mockResolvedValueOnce(
        new Map([["a", { file: "file-1", start: 20, end: null }]]),
      );
      await bundle.actions.loadTrackRegions();
      vi.mocked(fetchTrackRegions).mockRejectedValueOnce(new Error("offline"));
      await bundle.actions.loadTrackRegions();
      bundle.actions.playTrackAlone("a");
      expect(regionOf("a")).toEqual({ file: "file-1", start: 20, end: null });
    });
  });
});
