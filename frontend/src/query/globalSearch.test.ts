import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import init, { compile_sections } from "querydown-js";
import { FIXTURE_SCHEMA_JSON } from "../dev/recordFixture";
import { basicTextToQuerydown } from "./filterStrategy";
import {
  SEARCH_KINDS,
  countFromRows,
  countQuery,
  hitsFromRows,
  isSearchScope,
  kindsIn,
  NAME_COLUMNS,
  offersQuerydown,
  searchFilter,
  searchPageSize,
  searchQuery,
  searchTabFilter,
  searchTabName,
  searchesFor,
  underSearchDefinitions,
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
      const q = searchQuery(kind, searchFilter(kind, "dark side"), 1, 10);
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

/** The SQL `filter` on `base` compiles to, with `definitions`. */
function compiled(base: string, filter: string, definitions = ""): string {
  return compile_sections(
    FIXTURE_SCHEMA_JSON,
    "duckdb",
    base,
    definitions,
    filter,
    "",
    "$id",
  ).sql;
}

/** The SQL's WHERE clause, with the grouping parentheses that a default text
 * search term wears and a named column's doesn't taken out. */
function where(sql: string): string {
  return sql
    .slice(sql.indexOf("WHERE"))
    .replaceAll("(COALESCE", "COALESCE")
    .replaceAll("FALSE))", "FALSE)");
}

describe("searchFilter", () => {
  it("looks for each word of basic text in the name", () => {
    expect(searchFilter("track", "  can't  stop ")).toBe(
      `title:"can't" title:"stop"`,
    );
    expect(searchFilter("artist", "air")).toBe(`name:"air"`);
    expect(searchFilter("album", "   ")).toBe("");
    expect(searchesFor("   ")).toBe(false);
    expect(searchesFor(" a ")).toBe(true);
  });

  it("finds what a text search of the name alone would", () => {
    // With no prelude, Querydown's default text search looks in the name, the
    // one text column of each: the explicit conditions are the same SQL.
    for (const kind of SEARCH_KINDS) {
      const text = `dark it's ^e"x\\"y'`;
      const bare = compiled(kind, basicTextToQuerydown(text));
      expect(bare).toContain(
        `strip_accents("${kind}"."${NAME_COLUMNS[kind]}")`,
      );
      expect(where(compiled(kind, searchFilter(kind, text)))).toBe(where(bare));
    }
  });

  it("reads Querydown as it's written", () => {
    expect(searchFilter("album", " year:>1990 ", "querydown")).toBe(
      "year:>1990",
    );
  });

  it("compiles Querydown under the prelude, and basic text under none", () => {
    const q = searchQuery("album", "x", 0, 10);
    expect(underSearchDefinitions(q, "querydown", "$a: 1").definitions).toBe(
      "$a: 1",
    );
    expect(
      underSearchDefinitions(q, "basic_text", "$a: 1").definitions,
    ).toBeUndefined();
  });

  it("offers Querydown with one kind showing", () => {
    expect(offersQuerydown("all")).toBe(false);
    expect(offersQuerydown("track")).toBe(true);
  });
});

describe("searchTabFilter", () => {
  it("opens the search's own filter, with no presets, as Querydown", () => {
    expect(searchTabFilter("track", "rain", "basic_text")).toEqual({
      custom: `title:"rain"`,
      presets: [],
    });
    expect(searchTabFilter("album", "year:>1990", "querydown")).toEqual({
      custom: "year:>1990",
      presets: [],
    });
  });

  it("names the tab for the search", () => {
    expect(searchTabName("track", "  purple   rain ")).toBe(
      `Tracks matching "purple rain"`,
    );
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
