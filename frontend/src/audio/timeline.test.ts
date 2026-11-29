import { describe, expect, it } from "vitest";
import {
  addKindAt,
  addTrackAt,
  clampMarker,
  formatPosition,
  intervalText,
  markerIsClear,
  moveMarker,
  nextTrackNumber,
  parseTrackNumber,
  removeAddedTrack,
  resetMarker,
  timelineChanged,
  timelineOperations,
  timelineProblems,
  trackAt,
  trackRegions,
  type TimelineTrack,
} from "./timeline";

/** A saved track covering `start` to `end` (`null` at the file's own). */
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

/** The file every test here is about: five minutes long. */
const FILE = 300;

describe("moving a marker", () => {
  it("crops a track that was its whole file", () => {
    const tracks = moveMarker(
      [track("a", null, null)],
      "a",
      "start",
      12.5,
      FILE,
    );
    expect(tracks[0]).toMatchObject({ start: 12.5, end: null });
    expect(moveMarker(tracks, "a", "end", 280, FILE)[0]).toMatchObject({
      start: 12.5,
      end: 280,
    });
  });

  it("stores a marker at either end of the file as none", () => {
    const cropped = [track("a", 10, 290)];
    expect(moveMarker(cropped, "a", "start", -3, FILE)[0]!.start).toBeNull();
    expect(moveMarker(cropped, "a", "end", 400, FILE)[0]!.end).toBeNull();
  });

  it("keeps positions to the millisecond", () => {
    const moved = moveMarker(
      [track("a", null, null)],
      "a",
      "start",
      1.23456,
      FILE,
    );
    expect(moved[0]!.start).toBe(1.235);
  });

  it("stops at the neighboring track", () => {
    const tracks = [
      track("a", null, 100),
      track("b", 100, 200),
      track("c", 220, null),
    ];
    // Back into the track before, and on into the one after.
    expect(clampMarker(tracks, "b", "start", 50, FILE)).toBe(100);
    expect(clampMarker(tracks, "b", "end", 250, FILE)).toBe(220);
    // Into the gap between b and c is fine.
    expect(clampMarker(tracks, "b", "end", 210, FILE)).toBe(210);
  });

  it("keeps the two markers of a track apart", () => {
    const tracks = [track("a", 100, 200)];
    expect(clampMarker(tracks, "a", "start", 250, FILE)).toBe(199.5);
    expect(clampMarker(tracks, "a", "end", 50, FILE)).toBe(100.5);
  });

  it("leaves the other tracks as they were", () => {
    const tracks = [track("a", null, 100), track("b", 100, null)];
    const moved = moveMarker(tracks, "b", "start", 120, FILE);
    expect(moved[0]).toBe(tracks[0]);
    expect(moved[1]!.start).toBe(120);
  });
});

describe("clearing a marker", () => {
  it("takes it back to the end of the file", () => {
    const cleared = resetMarker([track("a", 10, 290)], "a", "start", FILE);
    expect(cleared[0]).toMatchObject({ start: null, end: 290 });
    expect(resetMarker(cleared, "a", "end", FILE)[0]!.end).toBeNull();
  });

  it("takes it only as far as the neighboring track", () => {
    const tracks = [
      track("a", null, 100),
      track("b", 130, 200),
      track("c", 250, null),
    ];
    expect(resetMarker(tracks, "b", "start", FILE)[1]!.start).toBe(100);
    expect(resetMarker(tracks, "b", "end", FILE)[1]!.end).toBe(250);
  });

  it("knows when there's nothing to clear", () => {
    const tracks = [track("a", null, 100), track("b", 100, 200)];
    expect(markerIsClear(tracks, "a", "start", FILE)).toBe(true);
    expect(markerIsClear(tracks, "a", "end", FILE)).toBe(true);
    expect(markerIsClear(tracks, "b", "start", FILE)).toBe(true);
    expect(markerIsClear(tracks, "b", "end", FILE)).toBe(false);
  });
});

describe("adding a track", () => {
  it("cuts the track at the playhead in two", () => {
    const tracks = addTrackAt(
      [track("a", null, null, { trackNumber: "12" })],
      140,
      FILE,
      "new",
      "a",
    )!;
    expect(tracks).toHaveLength(2);
    expect(tracks[0]).toMatchObject({ id: "a", start: null, end: 140 });
    expect(tracks[1]).toMatchObject({
      id: "new",
      added: true,
      copyOf: "a",
      splitFrom: "a",
      start: 140,
      end: null,
      trackNumber: "12.1",
    });
  });

  it("keeps the second half's end where the whole track ended", () => {
    const tracks = addTrackAt([track("a", 20, 250)], 100, FILE, "new", "a")!;
    expect(tracks[0]).toMatchObject({ start: 20, end: 100 });
    expect(tracks[1]).toMatchObject({ start: 100, end: 250 });
  });

  it("fills a stretch no track covers, from the playhead on", () => {
    const tracks = addTrackAt(
      [track("a", null, 100, { trackNumber: "3" }), track("b", 200, null)],
      150,
      FILE,
      "new",
      "a",
    )!;
    expect(tracks.map((t) => t.id)).toEqual(["a", "new", "b"]);
    expect(tracks[1]).toMatchObject({
      start: 150,
      end: 200,
      copyOf: "a",
      splitFrom: null,
      trackNumber: "3.1",
    });
  });

  it("fills up to the ends of the file with no marker there", () => {
    const after = addTrackAt([track("a", 100, 200)], 250, FILE, "new", "a")!;
    expect(after[1]).toMatchObject({ start: 250, end: null });
    const before = addTrackAt([track("a", 100, 200)], 0, FILE, "new", "a")!;
    expect(before[0]).toMatchObject({ id: "new", start: null, end: 100 });
  });

  it("takes after a saved track even when cut from a new one", () => {
    const once = addTrackAt([track("a", null, null)], 100, FILE, "n1", "a")!;
    const twice = addTrackAt(once, 200, FILE, "n2", "a")!;
    expect(twice[2]).toMatchObject({ id: "n2", copyOf: "a", splitFrom: "n1" });
  });

  it("won't leave a piece too short to hold two markers", () => {
    const tracks = [track("a", 100, 200)];
    expect(addKindAt(tracks, 100.2, FILE)).toBeNull();
    expect(addKindAt(tracks, 199.9, FILE)).toBeNull();
    expect(addKindAt(tracks, 150, FILE)).toBe("split");
    expect(addKindAt(tracks, 50, FILE)).toBe("fill");
    expect(addTrackAt(tracks, 100.2, FILE, "new", "a")).toBeUndefined();
    // A gap that's too short to be a track.
    expect(
      addKindAt([track("a", null, 100), track("b", 100.3, null)], 100.1, FILE),
    ).toBeNull();
    // Or too little of one left after the playhead.
    expect(addKindAt(tracks, 99.8, FILE)).toBeNull();
  });

  it("numbers each new track after the last tenth taken", () => {
    const tracks = [
      track("a", null, 100, { trackNumber: "12" }),
      track("b", 100, 200, { trackNumber: "12.1" }),
    ];
    expect(nextTrackNumber("12", tracks)).toBe("12.2");
    expect(nextTrackNumber("12.1", tracks)).toBe("12.2");
    expect(nextTrackNumber("", tracks)).toBe("");
    expect(nextTrackNumber("12.9", [])).toBe("13");
  });
});

describe("taking a new track back", () => {
  it("gives its stretch back to the track it was cut from", () => {
    const whole = [track("a", 20, 250)];
    const cut = addTrackAt(whole, 100, FILE, "new", "a")!;
    expect(removeAddedTrack(cut, "new", FILE)).toEqual(whole);
  });

  it("leaves the other track alone once the two no longer meet", () => {
    const cut = addTrackAt([track("a", null, null)], 100, FILE, "new", "a")!;
    const apart = moveMarker(cut, "a", "end", 90, FILE);
    expect(removeAddedTrack(apart, "new", FILE)).toEqual([
      track("a", null, 90),
    ]);
  });

  it("never removes a saved track", () => {
    const tracks = [track("a", null, 100), track("b", 100, null)];
    expect(removeAddedTrack(tracks, "b", FILE)).toEqual(tracks);
  });
});

describe("what's at a position", () => {
  it("finds the track covering it, its start included and its end not", () => {
    const tracks = [track("a", null, 100), track("b", 100, 200)];
    expect(trackAt(tracks, 0, FILE)?.id).toBe("a");
    expect(trackAt(tracks, 100, FILE)?.id).toBe("b");
    expect(trackAt(tracks, 200, FILE)).toBeUndefined();
  });
});

describe("what has to be put right", () => {
  it("finds nothing wrong with tracks that only meet", () => {
    const tracks = [track("a", null, 100), track("b", 100, null)];
    expect(timelineProblems(tracks, FILE).size).toBe(0);
  });

  it("names both of two tracks that overlap", () => {
    const tracks = [track("a", null, 120), track("b", 100, null)];
    const problems = timelineProblems(tracks, FILE);
    expect(problems.get("a")?.overlap).toBeDefined();
    expect(problems.get("b")?.overlap).toBeDefined();
  });

  it("wants a title, and a track number that's a number", () => {
    const problems = timelineProblems(
      [track("a", null, null, { title: "  ", trackNumber: "twelve" })],
      FILE,
    );
    expect(problems.get("a")).toEqual({
      title: "Needs a title",
      trackNumber: "Not a number",
    });
  });

  it("reads a track number", () => {
    expect(parseTrackNumber("")).toBeNull();
    expect(parseTrackNumber(" 12.1 ")).toBe(12.1);
    expect(parseTrackNumber("12.")).toBeUndefined();
    expect(parseTrackNumber("-1")).toBeUndefined();
  });
});

describe("saving", () => {
  const sources = new Map([
    [
      "a",
      {
        album: "album-1",
        discNumber: 2,
        credits: [
          { artist: "artist-1", order: 1, role: null },
          { artist: "artist-2", order: 2, role: "role-1" },
        ],
      },
    ],
  ]);

  it("has nothing to write for tracks left as they were", () => {
    const tracks = [track("a", null, 100, { trackNumber: "12" })];
    expect(
      timelineChanged(
        tracks,
        tracks.map((t) => ({ ...t })),
      ),
    ).toBe(false);
    // "12" and "12.0" are the same number.
    expect(
      timelineChanged(tracks, [{ ...tracks[0]!, trackNumber: "12.0" }]),
    ).toBe(false);
    expect(timelineOperations(tracks, tracks, "file-1", sources)).toEqual([]);
  });

  it("updates only the columns that changed", () => {
    const saved = [track("a", null, null, { trackNumber: "12" })];
    const edited = [
      track("a", 12.5, null, { trackNumber: "12", title: " Renamed " }),
    ];
    expect(timelineChanged(saved, edited)).toBe(true);
    expect(timelineOperations(saved, edited, "file-1", sources)).toEqual([
      {
        id: "update:a",
        operation: "update",
        table: "track",
        where: { id: "a" },
        values: { title: "Renamed", start_position: "12.5 seconds" },
      },
    ]);
  });

  it("clears a marker by writing none", () => {
    const saved = [track("a", 10, 290)];
    const edited = [track("a", null, 290)];
    expect(
      timelineOperations(saved, edited, "file-1", sources)[0],
    ).toMatchObject({
      values: { start_position: null },
    });
  });

  it("inserts a new track with its source's album, disc and credits", () => {
    const saved = [track("a", null, null, { trackNumber: "12" })];
    const edited = addTrackAt(saved, 140, FILE, "new", "a")!;
    const operations = timelineOperations(saved, edited, "file-1", sources);
    expect(operations).toEqual([
      {
        id: "update:a",
        operation: "update",
        table: "track",
        where: { id: "a" },
        values: { end_position: "140 seconds" },
      },
      {
        id: "insert:new",
        operation: "insert",
        table: "track",
        values: {
          id: "new",
          file: "file-1",
          start_position: "140 seconds",
          end_position: null,
          title: "New track",
          album: "album-1",
          disc_number: 2,
          track_number: 12.1,
        },
      },
      {
        id: "credit:new:0",
        operation: "insert",
        table: "credit",
        values: { track: "new", artist: "artist-1", order: 1, role: null },
      },
      {
        id: "credit:new:1",
        operation: "insert",
        table: "credit",
        values: { track: "new", artist: "artist-2", order: 2, role: "role-1" },
      },
    ]);
  });

  it("writes a position as an interval's text", () => {
    expect(intervalText(null)).toBeNull();
    expect(intervalText(3723.5004)).toBe("3723.5 seconds");
  });

  it("tells the engine which tracks are a stretch of the file", () => {
    const regions = trackRegions(
      [track("a", null, 100), track("b", 100, null), track("c", null, null)],
      "file-1",
    );
    expect(regions.get("a")).toEqual({ file: "file-1", start: 0, end: 100 });
    expect(regions.get("b")).toEqual({ file: "file-1", start: 100, end: null });
    expect(regions.get("c")).toBeNull();
  });
});

describe("a position as a clock", () => {
  it("shows minutes, seconds and hundredths", () => {
    expect(formatPosition(0)).toBe("0:00.00");
    expect(formatPosition(62.5)).toBe("1:02.50");
    expect(formatPosition(59.996)).toBe("1:00.00");
  });

  it("shows hours once there are any", () => {
    expect(formatPosition(3723.5)).toBe("1:02:03.50");
  });

  it("drops the decimals when asked", () => {
    expect(formatPosition(62.5, 0)).toBe("1:03");
    expect(formatPosition(75, 1)).toBe("1:15.0");
  });
});
