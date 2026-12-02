import { describe, expect, it } from "vitest";
import {
  exportColumnsKey,
  parseRememberedColumns,
  rememberedExclusions,
  rememberExclusions,
} from "./exportColumns";

/** Visible columns with these `ResultColumn.index`es, in order. */
const visible = (...indexes: number[]) => indexes.map((index) => ({ index }));

describe("exportColumnsKey", () => {
  it("is the display preset a sectioned page refers to", () => {
    expect(exportColumnsKey({ display: { preset: "p1" } })).toBe("p1");
    expect(exportColumnsKey({ display: { preset: "p1" }, full: null })).toBe(
      "p1",
    );
  });

  it("is null for custom display conditions, and for a full query", () => {
    expect(exportColumnsKey({ display: { custom: "title" } })).toBeNull();
    expect(
      exportColumnsKey({ display: { preset: "p1" }, full: "#track" }),
    ).toBeNull();
  });
});

describe("parseRememberedColumns", () => {
  it("reads what was stored", () => {
    expect(
      parseRememberedColumns(
        JSON.stringify({ p1: { columns: 4, unchecked: [3, 1] } }),
      ),
    ).toEqual({ p1: { columns: 4, unchecked: [1, 3] } });
  });

  it("is empty for nothing stored, and for what isn't JSON or an object", () => {
    expect(parseRememberedColumns(null)).toEqual({});
    expect(parseRememberedColumns("{")).toEqual({});
    expect(parseRememberedColumns("[1]")).toEqual({});
    expect(parseRememberedColumns("null")).toEqual({});
  });

  it("drops entries and positions it can't read", () => {
    expect(
      parseRememberedColumns(
        JSON.stringify({
          good: { columns: 3, unchecked: [0, 0, 5, -1, 1.5, "2", 2] },
          noCount: { unchecked: [0] },
          noList: { columns: 3 },
          nothingLeftOut: { columns: 3, unchecked: [7] },
          notAnObject: 3,
        }),
      ),
    ).toEqual({ good: { columns: 3, unchecked: [0, 2] } });
  });
});

describe("rememberedExclusions", () => {
  it("leaves out the remembered positions' columns", () => {
    expect(
      rememberedExclusions({ columns: 3, unchecked: [0, 2] }, visible(1, 4, 6)),
    ).toEqual([1, 6]);
  });

  it("leaves none out with nothing remembered", () => {
    expect(rememberedExclusions(undefined, visible(1, 2))).toEqual([]);
  });

  it("leaves none out once the preset lays out a different number of columns", () => {
    const remembered = { columns: 3, unchecked: [1] };
    expect(rememberedExclusions(remembered, visible(1, 2))).toEqual([]);
    expect(rememberedExclusions(remembered, visible(1, 2, 3, 4))).toEqual([]);
  });
});

describe("rememberExclusions", () => {
  it("remembers the positions of the columns left out", () => {
    expect(rememberExclusions({}, "p1", visible(1, 4, 6), [6, 1])).toEqual({
      p1: { columns: 3, unchecked: [0, 2] },
    });
  });

  it("replaces the preset's entry and keeps the others", () => {
    const before = {
      p1: { columns: 2, unchecked: [0] },
      p2: { columns: 2, unchecked: [1] },
    };
    expect(rememberExclusions(before, "p1", visible(0, 1), [1])).toEqual({
      p1: { columns: 2, unchecked: [1] },
      p2: { columns: 2, unchecked: [1] },
    });
    expect(before.p1).toEqual({ columns: 2, unchecked: [0] });
  });

  it("forgets the preset's entry when every column went in", () => {
    const before = {
      p1: { columns: 2, unchecked: [0] },
      p2: { columns: 2, unchecked: [1] },
    };
    expect(rememberExclusions(before, "p1", visible(0, 1), [])).toEqual({
      p2: { columns: 2, unchecked: [1] },
    });
  });

  it("ignores left-out columns that aren't visible", () => {
    expect(rememberExclusions({}, "p1", visible(0, 1), [9])).toEqual({});
  });

  it("round-trips through storage", () => {
    const all = rememberExclusions({}, "p1", visible(2, 3, 5), [3]);
    const read = parseRememberedColumns(JSON.stringify(all));
    expect(rememberedExclusions(read.p1, visible(2, 3, 5))).toEqual([3]);
  });
});
