import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import init, { compile_sections } from "querydown-js";
import { FIXTURE_SCHEMA_JSON } from "../dev/recordFixture";
import {
  SEARCH_KINDS,
  countFromRows,
  countQuery,
  hitsFromRows,
  isSearchScope,
  kindsIn,
  searchFilter,
  searchPageSize,
  searchQuery,
} from "./globalSearch";

beforeAll(async () => {
  const wasm = new URL(
    "../../vendor/querydown-js/querydown_js_bg.wasm",
    import.meta.url,
  );
  await init({ module_or_path: readFileSync(wasm) });
});

describe("searchQuery", () => {
  it("pages through a kind's results", () => {
    expect(searchQuery("album", "moon", 2, 10)).toMatchObject({
      base: "album",
      filter: "moon",
      limit: 10,
      offset: 20,
    });
  });

  it("compiles for every kind, searching the name alone, with no prelude", () => {
    for (const kind of SEARCH_KINDS) {
      const q = searchQuery(kind, searchFilter("dark side"), 1, 10);
      expect(q.definitions).toBeUndefined();
      const { sql } = compile_sections(
        FIXTURE_SCHEMA_JSON,
        "duckdb",
        q.base,
        "",
        q.filter,
        q.sort,
        q.display,
        { limit: q.limit, offset: q.offset },
      );
      const name = kind === "artist" ? "name" : "title";
      expect(sql).toContain(`strip_accents("${kind}"."${name}")`);
      expect(sql).toContain("LIMIT 10");
      expect(sql).toContain("OFFSET 10");
    }
  });

  it("counts every result, unpaged", () => {
    for (const kind of SEARCH_KINDS) {
      const q = countQuery(kind, "x");
      const { sql } = compile_sections(
        FIXTURE_SCHEMA_JSON,
        "duckdb",
        q.base,
        "",
        q.filter,
        q.sort,
        q.display,
      );
      expect(sql).toContain("count(*)");
      expect(sql).not.toContain("LIMIT");
    }
  });
});

describe("searchFilter", () => {
  it("reads the text as basic text", () => {
    expect(searchFilter("  can't  stop ")).toBe(`"can't" stop`);
    expect(searchFilter("   ")).toBe("");
  });
});

describe("scopes", () => {
  it("shows a few of each kind, or more of one", () => {
    expect(kindsIn("all")).toEqual(["artist", "album", "track"]);
    expect(kindsIn("album")).toEqual(["album"]);
    expect(searchPageSize("all")).toBe(10);
    expect(searchPageSize("track")).toBe(30);
  });

  it("reads back only a scope", () => {
    expect(isSearchScope("artist")).toBe(true);
    expect(isSearchScope("playlist")).toBe(false);
    expect(isSearchScope(null)).toBe(false);
  });
});

describe("hitsFromRows", () => {
  it("describes an artist by their tracks and albums", () => {
    expect(
      hitsFromRows("artist", [
        ["a1", "Air", "12", "2"],
        ["a2", "Guest", "1", "0"],
      ]),
    ).toEqual([
      { kind: "artist", id: "a1", name: "Air", detail: "12 tracks · 2 albums" },
      { kind: "artist", id: "a2", name: "Guest", detail: "1 track" },
    ]);
  });

  it("describes an album or a track by what's known of it", () => {
    expect(
      hitsFromRows("album", [["b1", "Moon Safari", "Air", "1998"]]),
    ).toEqual([
      { kind: "album", id: "b1", name: "Moon Safari", detail: "Air · 1998" },
    ]);
    expect(
      hitsFromRows("track", [
        ["t1", "La femme d'argent", "", "Moon Safari"],
        ["t2", "Untitled", null, null],
        [null, "No id", null, null],
      ]),
    ).toEqual([
      {
        kind: "track",
        id: "t1",
        name: "La femme d'argent",
        detail: "Moon Safari",
      },
      { kind: "track", id: "t2", name: "Untitled", detail: "" },
    ]);
  });

  it("reads a count", () => {
    expect(countFromRows([["42"]])).toBe(42);
    expect(countFromRows([])).toBe(0);
  });
});
