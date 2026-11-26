import { describe, expect, it } from "vitest";
import type { DeletePlan } from "./deletePlan";
import {
  albumsToIgnore,
  canIgnore,
  ignoreArtistsSql,
  ignoreOperations,
  ignoreSpare,
  loadIgnoreInfo,
  type IgnoreInfo,
} from "./ignoreAlbum";

const keys = (...ids: string[]) =>
  ids.map((value) => [{ column: "id", value }]);

const tables = (...names: string[]) => names.map((name) => ({ name }));
const ALL = tables(
  "album",
  "track",
  "credit",
  "artist",
  "ignored_album",
  "artist_ignored_album",
);

/** A plan that deletes the records `deleted` names, by table. */
const planDeleting = (
  deleted: Record<string, string[]>,
): Pick<DeletePlan, "deleted"> => ({
  deleted: new Map(
    Object.entries(deleted).map(([table, ids]) => [table, keys(...ids)]),
  ),
});

describe("canIgnore", () => {
  it("offers to ignore albums, in a library with the tables for it", () => {
    expect(canIgnore(ALL)).toBe(true);
    expect(canIgnore(tables("album", "track", "credit", "artist"))).toBe(false);
  });
});

describe("albumsToIgnore", () => {
  it("is the albums the plan deletes, whatever it was asked to", () => {
    expect(albumsToIgnore(planDeleting({ track: ["t1"] }))).toEqual([]);
    expect(
      albumsToIgnore(planDeleting({ track: ["t1"], album: ["a1", "a2"] })),
    ).toEqual(["a1", "a2"]);
  });
});

describe("ignoreArtistsSql", () => {
  it("ranks each album's artists by their credits, keeping the ties", () => {
    const sql = ignoreArtistsSql(["a1"]);
    expect(sql).toContain("WHERE t.album IN ('a1')");
    expect(sql).toContain(
      "QUALIFY rank() OVER (PARTITION BY t.album ORDER BY count(*) DESC) = 1",
    );
  });
});

describe("loadIgnoreInfo", () => {
  it("reads each album's title, year and main artists", async () => {
    const asked: string[] = [];
    const info = await loadIgnoreInfo(["a1", "a2", "gone"], (sql) => {
      asked.push(sql);
      return Promise.resolve(
        sql.includes("main.credit")
          ? [
              ["a1", "x1"],
              ["a1", "x2"],
            ]
          : [
              ["a1", "Abbey Road", "1969"],
              ["a2", null, null],
            ],
      );
    });
    expect(info).toEqual(
      new Map([
        ["a1", { title: "Abbey Road", year: 1969, artists: ["x1", "x2"] }],
        ["a2", { title: "", year: null, artists: [] }],
      ]),
    );
    expect(asked.every((sql) => sql.includes("IN ('a1', 'a2', 'gone')"))).toBe(
      true,
    );
    expect(ignoreSpare(info)).toEqual({ artist: new Set(["x1", "x2"]) });
  });
});

describe("ignoreOperations", () => {
  const info: IgnoreInfo = new Map([
    ["a1", { title: "Abbey Road", year: 1969, artists: ["x1", "x2"] }],
    ["a2", { title: "Untitled", year: null, artists: [] }],
  ]);

  it("records each album with its artists, after the deletion", () => {
    expect(
      ignoreOperations(
        ["a1", "a2", "gone"],
        info,
        "  Too slick  ",
        "2026-01-15 12:00:00",
      ),
    ).toEqual([
      {
        operation: "insert",
        id: "ignore0",
        table: "ignored_album",
        values: {
          title: "Abbey Road",
          year: 1969,
          timestamp: "2026-01-15 12:00:00",
          reason: "Too slick",
        },
      },
      {
        operation: "insert",
        id: "ignore0.artist0",
        table: "artist_ignored_album",
        values: { artist: "x1", ignored_album: { id: "ignore0" } },
      },
      {
        operation: "insert",
        id: "ignore0.artist1",
        table: "artist_ignored_album",
        values: { artist: "x2", ignored_album: { id: "ignore0" } },
      },
      // An album with no credits is still recorded; one that was never read
      // (gone already) isn't.
      {
        operation: "insert",
        id: "ignore1",
        table: "ignored_album",
        values: {
          title: "Untitled",
          year: null,
          timestamp: "2026-01-15 12:00:00",
          reason: "Too slick",
        },
      },
    ]);
  });

  it("records no reason for a blank one", () => {
    const [op] = ignoreOperations(["a2"], info, " ", "2026-01-15 12:00:00");
    expect(op).toMatchObject({ values: { reason: null } });
  });
});
