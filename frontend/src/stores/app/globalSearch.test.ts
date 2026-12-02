import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecordQuery } from "../../query/recordForm";

// The global search's store side: searching as the user types, the scope and
// the pages, and what taking a result does. The queries themselves are
// `query/globalSearch.test.ts`'s; here they're answered by a stand-in.

vi.mock("../../query/recordData", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../query/recordData")>();
  return {
    ...actual,
    runRecordQuery: vi.fn(),
    // The compiler isn't loaded here, to tell its errors from others.
    compileErrorReason: vi.fn(() => undefined),
  };
});
vi.mock("../../api/track", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/track")>();
  return { ...actual, fetchTrackMetadata: vi.fn(() => Promise.resolve(null)) };
});
vi.mock("../../api/query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/query")>();
  return { ...actual, runSqlScalar: vi.fn() };
});
vi.mock("../../query/querydown", () => ({
  querydownReady: vi.fn(() => Promise.resolve()),
  querydownLoaded: vi.fn(() => true),
}));

import { runSqlScalar } from "../../api/query";
import { runRecordQuery } from "../../query/recordData";
import { readSchemaTables } from "../../query/schema";
import { FIXTURE_SCHEMA_JSON } from "../../dev/recordFixture";
import { createAppStore, selectQueryTab, type AppStoreBundle } from "./index";
import { fakeEnv, FakePlayer } from "./testEnv";
import type { AppEnv } from "../env";

/** Every query the stand-in was asked. */
const asked = () =>
  vi.mocked(runRecordQuery).mock.calls.map(([q]) => q as RecordQuery);

/** What a query searched for: its filter, with basic text's conditions on the
 * name (`name:"air"`) read back as the words they were typed as. */
const searched = (q: RecordQuery) =>
  q.filter.replace(/\b(?:name|title):"([^"]*)"/g, "$1");

/** Answers a search query with one row per page slot named after what was
 * searched, kind and offset ("air artist 0"), and a count with 25. */
function answerAll() {
  vi.mocked(runRecordQuery).mockImplementation((q) => {
    if (q.display === "$%count") return Promise.resolve([["25"]]);
    if (q.limit === undefined) return Promise.resolve([]);
    const rows = Array.from({ length: 2 }, (_, i) => {
      const at = (q.offset ?? 0) + i;
      return [`${q.base}-${at}`, `${searched(q)} ${q.base} ${at}`, null, null];
    });
    return Promise.resolve(rows);
  });
}

describe("the global search", () => {
  let env: AppEnv;
  let bundle: AppStoreBundle;
  let player: FakePlayer | undefined;
  const state = () => bundle.store.getState();
  const names = () =>
    state().globalSearch!.sections.artist.hits.map((h) => h.name);

  const make = () => {
    const store = createAppStore(env);
    store.store.setState((s) => {
      s.schema = {
        status: "ready",
        json: FIXTURE_SCHEMA_JSON,
        ...readSchemaTables(FIXTURE_SCHEMA_JSON),
      };
    });
    return store;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(runRecordQuery).mockReset();
    answerAll();
    player = undefined;
    env = fakeEnv({
      createPlayer: (events) => (player = new FakePlayer(events)),
    });
    bundle = make();
    bundle.actions.toggleGlobalSearch();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Types `text` and lets typing settle and the answers land. */
  const type = async (text: string) => {
    bundle.actions.setGlobalSearchText(text);
    await vi.runAllTimersAsync();
  };

  it("opens empty, and the same toggle closes it", () => {
    expect(state().globalSearch).toMatchObject({ text: "", highlight: 0 });
    bundle.actions.toggleGlobalSearch();
    expect(state().globalSearch).toBeNull();
  });

  it("searches every kind once typing settles, counting each", async () => {
    bundle.actions.setGlobalSearchText("a");
    bundle.actions.setGlobalSearchText("ai");
    bundle.actions.setGlobalSearchText("air");
    expect(asked()).toEqual([]);
    await vi.runAllTimersAsync();
    // One search and one count of each kind, for what was typed last.
    expect(asked()).toHaveLength(6);
    // Each in its records' names, under no prelude.
    expect(asked().map((q) => [q.base, q.filter])).toEqual(
      expect.arrayContaining([
        ["artist", 'name:"air"'],
        ["album", 'title:"air"'],
        ["track", 'title:"air"'],
      ]),
    );
    expect(asked().every((q) => q.definitions === undefined)).toBe(true);
    const search = state().globalSearch!;
    for (const kind of ["artist", "album", "track"] as const) {
      expect(search.sections[kind]).toMatchObject({
        status: "ready",
        total: 25,
        page: 0,
      });
    }
    expect(names()).toEqual(["air artist 0", "air artist 1"]);
    const pages = asked().filter((q) => q.limit !== undefined);
    expect(pages.map((q) => [q.limit, q.offset])).toEqual([
      [10, 0],
      [10, 0],
      [10, 0],
    ]);
  });

  it("searches once the schema is in, when it was typed before", async () => {
    bundle.store.setState((s) => {
      s.schema.json = undefined;
    });
    await type("air");
    expect(state().globalSearch!.sections.artist.status).toBe("loading");
    expect(asked()).toEqual([]);
    vi.mocked(runSqlScalar).mockResolvedValue(FIXTURE_SCHEMA_JSON);
    await bundle.actions.loadSchema();
    await vi.runAllTimersAsync();
    expect(names()).toEqual(["air artist 0", "air artist 1"]);
  });

  it("clears the results at once when the box is cleared", async () => {
    await type("air");
    bundle.actions.setGlobalSearchText("  ");
    expect(state().globalSearch!.sections.artist).toMatchObject({
      status: "idle",
      hits: [],
    });
  });

  it("keeps a later search's answer over an earlier one answering late", async () => {
    let release: (rows: (string | null)[][]) => void = () => {};
    vi.mocked(runRecordQuery).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    await type("slow");
    await type("fast");
    release([["x", "slow artist", null, null]]);
    await vi.runAllTimersAsync();
    expect(names()).toEqual(["fast artist 0", "fast artist 1"]);
  });

  it("shows one kind, more of it, and remembers that", async () => {
    await type("air");
    vi.mocked(runRecordQuery).mockClear();
    bundle.actions.setGlobalSearchScope("album");
    await vi.runAllTimersAsync();
    expect(asked().map((q) => [q.base, q.limit])).toEqual([
      ["album", 30],
      ["album", undefined],
    ]);
    expect(make().store.getState().globalSearchScope).toBe("album");
    bundle.actions.setGlobalSearchScope("all");
    expect(make().store.getState().globalSearchScope).toBe("all");
  });

  it("reads the text as Querydown with one kind showing, under the prelude", async () => {
    bundle.store.setState((s) => {
      s.settingOverrides = { querydown_prelude: "$fave: rating:>1" };
    });
    bundle.actions.setGlobalSearchScope("album");
    await type("dark side");
    // Not offered with every kind showing.
    expect(state().globalSearch!.strategy).toBe("basic_text");
    vi.mocked(runRecordQuery).mockClear();
    bundle.actions.setGlobalSearchStrategy("querydown");
    // Basic text becomes the Querydown it stood for, searched for at once.
    expect(state().globalSearch).toMatchObject({
      strategy: "querydown",
      text: "dark side",
    });
    await vi.runAllTimersAsync();
    expect(asked().map((q) => [q.base, q.filter])).toEqual([
      ["album", "dark side"],
      ["album", "dark side"],
    ]);
    expect(asked().every((q) => q.definitions?.includes("$fave"))).toBe(true);

    // A Querydown mistake is the section's to show, not a logged failure.
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(runRecordQuery).mockRejectedValue(new Error("no such column"));
    await type("year:>");
    expect(state().globalSearch!.sections.album).toMatchObject({
      status: "error",
      error: "no such column",
    });
    expect(logged).not.toHaveBeenCalled();
    logged.mockRestore();
    answerAll();

    // Every kind showing reads it as basic text again, as it's written.
    vi.mocked(runRecordQuery).mockClear();
    bundle.actions.setGlobalSearchScope("all");
    expect(state().globalSearch).toMatchObject({
      strategy: "basic_text",
      text: "year:>",
    });
    await vi.runAllTimersAsync();
    expect(asked().every((q) => q.definitions === undefined)).toBe(true);
  });

  it("starts each open on basic text", () => {
    bundle.actions.setGlobalSearchScope("track");
    bundle.actions.setGlobalSearchStrategy("querydown");
    expect(state().globalSearch!.strategy).toBe("querydown");
    bundle.actions.toggleGlobalSearch();
    bundle.actions.toggleGlobalSearch();
    expect(state().globalSearch!.strategy).toBe("basic_text");
    // Nor with every kind showing.
    bundle.actions.setGlobalSearchScope("all");
    bundle.actions.setGlobalSearchStrategy("querydown");
    expect(state().globalSearch!.strategy).toBe("basic_text");
  });

  it("opens a kind's results in a new tab beside the one in front", async () => {
    bundle.actions.newQueryTab();
    const first = state().activeTabId!;
    bundle.actions.newQueryTab();
    bundle.actions.selectTab(first);
    // (Open since `beforeEach`.)
    await type("purple rain");
    bundle.actions.openGlobalSearchInTab("track");
    expect(state().globalSearch).toBeNull();
    const at = state().tabs.findIndex((t) => t.id === state().activeTabId);
    expect(state().tabs[at - 1].id).toBe(first);
    const tab = selectQueryTab(state(), state().activeTabId!)!;
    expect(tab.name).toBe('Tracks matching "purple rain"');
    expect(tab.live.base).toBe("track");
    // The search's own filter, which names the column it looked in, so the
    // tab's prelude (and its text search) can't widen it.
    expect(tab.live.filter).toEqual({
      custom: 'title:"purple" title:"rain"',
      presets: [],
    });

    // Querydown opens as it's written.
    bundle.actions.toggleGlobalSearch();
    bundle.actions.setGlobalSearchScope("album");
    bundle.actions.setGlobalSearchStrategy("querydown");
    await type("year:>1990");
    bundle.actions.openGlobalSearchInTab("album");
    const albums = selectQueryTab(state(), state().activeTabId!)!;
    expect(albums.live.base).toBe("album");
    expect(albums.live.filter).toEqual({ custom: "year:>1990", presets: [] });
  });

  it("turns one kind's page, keeping its count", async () => {
    await type("air");
    vi.mocked(runRecordQuery).mockClear();
    bundle.actions.setGlobalSearchPage("artist", 2);
    await vi.runAllTimersAsync();
    expect(asked().map((q) => [q.base, q.offset])).toEqual([["artist", 20]]);
    expect(state().globalSearch!.sections.artist).toMatchObject({
      page: 2,
      total: 25,
    });
    expect(names()).toEqual(["air artist 20", "air artist 21"]);
    // A new search starts from the first page.
    await type("airs");
    expect(state().globalSearch!.sections.artist.page).toBe(0);
  });

  it("moves the highlight through every kind's results, stopping at the ends", async () => {
    await type("air");
    bundle.actions.moveGlobalSearchHighlight(-1);
    expect(state().globalSearch!.highlight).toBe(0);
    bundle.actions.moveGlobalSearchHighlight(3);
    expect(state().globalSearch!.highlight).toBe(3);
    bundle.actions.moveGlobalSearchHighlight(10);
    expect(state().globalSearch!.highlight).toBe(5);
  });

  it("plays a track on its own, with only the queue after it", async () => {
    await type("air");
    bundle.store.setState((s) => {
      s.queuedTracks = [{ id: "q1", sourceTabId: null, rowIndex: null }];
    });
    const track = state().globalSearch!.sections.track.hits[0];
    bundle.actions.chooseGlobalSearchHit(track, "track.play");
    expect(state().globalSearch).toBeNull();
    expect(state().currentTrack).toMatchObject({
      id: "track-0",
      sourceTabId: null,
      rowIndex: null,
    });
    expect(player?.current).toBe("track-0");
    expect(player?.history).toEqual([]);
    expect(player?.queue).toEqual(["q1"]);
  });

  it("stops after a track played on its own", async () => {
    await type("air");
    bundle.actions.chooseGlobalSearchHit(
      state().globalSearch!.sections.track.hits[1],
      "track.play",
    );
    expect(player?.queue).toEqual([]);
  });

  it("slides a track's actions out, and queues it after what's queued", async () => {
    await type("air");
    bundle.store.setState((s) => {
      s.queuedTracks = [{ id: "q1", sourceTabId: null, rowIndex: null }];
    });
    const track = state().globalSearch!.sections.track.hits[0];
    // A track can be played or queued, so taking it offers both.
    bundle.actions.chooseGlobalSearchHit(track);
    expect(state().globalSearch!.revealed).toBe("track-0");
    expect(state().currentTrack).toBeNull();

    bundle.actions.chooseGlobalSearchHit(track, "track.queue");
    expect(state().globalSearch).toBeNull();
    expect(state().currentTrack).toBeNull();
    expect(state().queuedTracks).toEqual([
      { id: "q1", sourceTabId: null, rowIndex: null },
      { id: "track-0", sourceTabId: null, rowIndex: null },
    ]);
  });

  it("opens an album onto its tracks", async () => {
    await type("air");
    bundle.actions.chooseGlobalSearchHit(
      state().globalSearch!.sections.album.hits[0],
    );
    expect(state().globalSearch).toBeNull();
    const tab = selectQueryTab(state(), state().activeTabId!);
    expect(tab?.live.base).toBe("track");
    expect(tab?.live.filter.custom).toContain("album-0");
  });

  it("slides an artist's actions out, and takes one", async () => {
    await type("air");
    const artist = state().globalSearch!.sections.artist.hits[0];
    bundle.actions.chooseGlobalSearchHit(artist);
    expect(state().globalSearch!.revealed).toBe("artist-0");
    bundle.actions.chooseGlobalSearchHit(artist);
    expect(state().globalSearch!.revealed).toBeNull();
    // Moving the highlight puts them away too.
    bundle.actions.chooseGlobalSearchHit(artist);
    bundle.actions.moveGlobalSearchHighlight(1);
    expect(state().globalSearch!.revealed).toBeNull();

    bundle.actions.chooseGlobalSearchHit(artist, "artist.show_albums");
    expect(state().globalSearch).toBeNull();
    const tab = selectQueryTab(state(), state().activeTabId!);
    expect(tab?.live.base).toBe("album");
    expect(tab?.live.filter.custom).toContain("artist-0");
  });
});
