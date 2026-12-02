import { describe, expect, it } from "vitest";
import { columnMetadataFromAnnotation } from "./columns";
import {
  embedPreview,
  embedText,
  laidOutCells,
  visibleCells,
} from "./embedPreview";
import { DEFAULT_THUMBNAIL } from "./format";

const HIDDEN = columnMetadataFromAnnotation({ hide: "yes" });
const PLAIN = columnMetadataFromAnnotation(null);
/** A column of attachments, as the query page shows one by default: thumbnails
 * placed at the row's left. */
const COVER = { ...PLAIN, formatter: DEFAULT_THUMBNAIL };
const thumbnailAt = (place: "left" | "right" | "inline") =>
  columnMetadataFromAnnotation({ formatter: { type: "thumbnail", place } });

describe("embedPreview", () => {
  it("keeps cells with a column left to show", () => {
    expect(embedPreview(["a", "b"], [HIDDEN, PLAIN], ["key"])).toEqual({
      cells: ["a", "b"],
      columns: [HIDDEN, PLAIN],
    });
  });

  it("lets the key stand in for columns that are all hidden", () => {
    expect(embedPreview(["a"], [HIDDEN], ["key"])).toEqual({ cells: ["key"] });
  });

  it("lets the key stand in for no cells at all", () => {
    expect(embedPreview([], [], ["key"])).toEqual({ cells: ["key"] });
  });
});

describe("visibleCells", () => {
  it("skips hidden columns, and each keeps its own position", () => {
    const shown = visibleCells({
      cells: ["a", "b"],
      columns: [HIDDEN, PLAIN],
    });
    expect(shown).toEqual([{ index: 1, value: "b", meta: PLAIN }]);
  });

  it("gives a column nothing annotated the defaults", () => {
    const shown = visibleCells({ cells: ["a"] });
    expect(shown[0]?.meta).toEqual(PLAIN);
  });
});

describe("laidOutCells", () => {
  it("leads with a thumbnail placed left, and ends with one placed right", () => {
    const shown = laidOutCells({
      cells: ["right", "title", "inline", "left"],
      columns: [thumbnailAt("right"), PLAIN, thumbnailAt("inline"), COVER],
    });
    expect(shown.map((c) => c.value)).toEqual([
      "left",
      "title",
      "inline",
      "right",
    ]);
    expect(shown.map((c) => c.index)).toEqual([3, 1, 2, 0]);
  });

  it("keeps the cells' order with no thumbnails to place", () => {
    const shown = laidOutCells({ cells: ["a", "b"], columns: [PLAIN, PLAIN] });
    expect(shown.map((c) => c.value)).toEqual(["a", "b"]);
  });
});

describe("embedText", () => {
  it("has no words for a thumbnail, whose value is an attachment's id", () => {
    expect(
      embedText({ cells: ["c0ffee", "Lemonade"], columns: [COVER, PLAIN] }),
    ).toBe("Lemonade");
  });

  it("reads as the widget does: formatted, without what's hidden", () => {
    expect(
      embedText({
        cells: ["id", "3.14159", "lead", null],
        columns: [
          HIDDEN,
          columnMetadataFromAnnotation({
            formatter: { type: "number", decimalPlaces: 1 },
          }),
          columnMetadataFromAnnotation({ prefix: "as " }),
          PLAIN,
        ],
      }),
    ).toBe("3.1 as lead");
  });
});
