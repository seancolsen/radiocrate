import { readFileSync } from "node:fs";
import * as arrow from "apache-arrow";
import init from "querydown-js";
import { beforeAll, describe, expect, it, vi } from "vitest";

// The query API answers with one canned row; the compile in front of it is
// the real one.
vi.mock("../api/query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/query")>();
  return {
    ...actual,
    runSql: vi.fn(() =>
      Promise.resolve(
        new arrow.Table({ name: arrow.vectorFromArray(["Road trip"]) }),
      ),
    ),
  };
});
// Initialized below, from the file rather than a Vite asset URL.
vi.mock("./querydown", () => ({ querydownReady: () => Promise.resolve() }));
// The lineage WASM's answer is the test's to give.
vi.mock("./lineage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./lineage")>();
  return {
    ...actual,
    analyzeColumnSources: vi.fn(() => Promise.resolve(undefined)),
  };
});

import { runSql } from "../api/query";
import {
  ATTACHMENT_IDS,
  FIXTURE_APP_SCHEMA_JSON,
  FIXTURE_ATTACHMENT_SCHEMA_JSON,
} from "../dev/recordFixture";
import { DEFAULT_THUMBNAIL } from "./format";
import { analyzeColumnSources } from "./lineage";
import { recordRowsOf, runDisplayQuery, runRecordQuery } from "./recordData";
import { buildResultFromArrow } from "./result";

beforeAll(async () => {
  const wasm = new URL(
    "../../vendor/querydown-js/querydown_js_bg.wasm",
    import.meta.url,
  );
  await init({ module_or_path: readFileSync(wasm) });
});

/** A one-value `Interval(MONTH_DAY_NANO)` vector: what `file.duration` arrives as. */
function intervalOf(seconds: bigint): arrow.Vector {
  const buffer = new ArrayBuffer(16);
  new DataView(buffer).setBigInt64(8, seconds * 1_000_000_000n, true);
  return new arrow.Vector([
    arrow.makeData({
      type: new arrow.Interval(arrow.IntervalUnit.MONTH_DAY_NANO),
      length: 1,
      nullCount: 0,
      data: new Int32Array(buffer),
    }),
  ]);
}

describe("recordRowsOf", () => {
  it("reads cells as plain text, whatever their annotations say", () => {
    const table = new arrow.Table({
      name: arrow.vectorFromArray(["Lemonade"]),
      missing: arrow.vectorFromArray([null], new arrow.Utf8()),
    });
    const result = buildResultFromArrow(table, [{ prefix: "x" }, null]);
    expect(recordRowsOf(result)).toEqual([["Lemonade", null]]);
  });

  it("reads an interval as its text, which a duration formatter can parse", () => {
    const table = new arrow.Table({ duration: intervalOf(222n) });
    expect(recordRowsOf(buildResultFromArrow(table, [null]))).toEqual([
      ["00:03:42"],
    ]);
  });
});

describe("runRecordQuery", () => {
  it("compiles a query on a table of another schema", async () => {
    // The record editor names a table as the app does (`/app/playlist`); the
    // compiler takes another schema's as its path.
    const rows = await runRecordQuery(
      {
        base: "/app/playlist",
        filter: 'id:="playlist-1"',
        sort: "",
        display: "$name",
        definitions: "#/app/playlist.name = #/app/source.name%min",
      },
      FIXTURE_APP_SCHEMA_JSON,
    );
    expect(rows).toEqual([["Road trip"]]);
    const sql = vi.mocked(runSql).mock.calls[0][0];
    expect(sql).toMatch(/"?app"?\."?playlist"?/);
    expect(sql).toMatch(/"?app"?\."?source"?/);
  });
});

describe("runDisplayQuery", () => {
  it("shows a column of attachments as thumbnails, as the query page does", async () => {
    vi.mocked(runSql).mockResolvedValueOnce(
      new arrow.Table({
        title: arrow.vectorFromArray(["Lemonade"]),
        cover: arrow.vectorFromArray([ATTACHMENT_IDS.cover]),
      }),
    );
    vi.mocked(analyzeColumnSources).mockResolvedValueOnce([
      [{ table: "album", column: "title" }],
      [{ table: "album", column: "cover" }],
    ]);
    const { rows, columns } = await runDisplayQuery(
      { base: "album", filter: "", sort: "", display: "$title $cover" },
      FIXTURE_ATTACHMENT_SCHEMA_JSON,
    );
    // The cells stay the ids, for whoever draws them.
    expect(rows).toEqual([["Lemonade", ATTACHMENT_IDS.cover]]);
    expect(columns[0]?.formatter).toBeUndefined();
    expect(columns[1]?.formatter).toEqual(DEFAULT_THUMBNAIL);
  });

  it("analyzes nothing under a schema with no attachment fields", async () => {
    vi.mocked(analyzeColumnSources).mockClear();
    await runDisplayQuery(
      { base: "album", filter: "", sort: "", display: "$title" },
      FIXTURE_APP_SCHEMA_JSON,
    );
    expect(analyzeColumnSources).not.toHaveBeenCalled();
  });
});
