import { describe, expect, it } from "vitest";
import {
  computeFieldLayout,
  computeRowLayout,
  createLayoutMemo,
  createRowLayoutMemo,
  type ColSize,
  type FieldLayout,
  type FlowColumn,
  type RowMetrics,
} from "./fieldLayout";

const col = (min: number, max: number): ColSize => ({ min, max });

/** Sum of widths on a given line, plus the gaps between them. */
function lineExtent(layout: FieldLayout, line: number, gap: number): number {
  const widths = layout.placements
    .filter((p) => p.line === line)
    .map((p) => p.width);
  const gaps = gap * Math.max(0, widths.length - 1);
  return widths.reduce((a, b) => a + b, 0) + gaps;
}

describe("computeFieldLayout", () => {
  it("empty input", () => {
    const layout = computeFieldLayout([], 1000, 8);
    expect(layout.lineCount).toBe(0);
    expect(layout.placements).toHaveLength(0);
  });

  it("wide window expands past max and fills width", () => {
    const cols = [col(50, 100), col(50, 300)];
    const layout = computeFieldLayout(cols, 1000, 0);
    expect(layout.lineCount).toBe(1);
    expect(layout.placements.every((p) => p.line === 0)).toBe(true);
    expect(Math.abs(lineExtent(layout, 0, 0) - 1000)).toBeLessThan(0.5);
    expect(layout.placements[0].width).toBeGreaterThan(100);
    expect(layout.placements[1].width).toBeGreaterThan(300);
    // Surplus is proportional to max, so the wider column stays wider.
    expect(layout.placements[1].width).toBeGreaterThan(
      layout.placements[0].width,
    );
  });

  it("mid window shrinks toward min", () => {
    const cols = [col(50, 200), col(50, 200)];
    const layout = computeFieldLayout(cols, 300, 0);
    expect(layout.lineCount).toBe(1);
    expect(Math.abs(lineExtent(layout, 0, 0) - 300)).toBeLessThan(0.5);
    for (const p of layout.placements) {
      expect(p.width).toBeGreaterThanOrEqual(50 - 0.5);
      expect(p.width).toBeLessThanOrEqual(200 + 0.5);
    }
  });

  it("exact min width", () => {
    const cols = [col(100, 200), col(100, 200)];
    const layout = computeFieldLayout(cols, 200, 0);
    expect(layout.lineCount).toBe(1);
    for (const p of layout.placements) {
      expect(Math.abs(p.width - 100)).toBeLessThan(0.5);
    }
  });

  it("wraps and balances evenly", () => {
    const cols = [col(100, 100), col(100, 100), col(100, 100), col(100, 100)];
    const layout = computeFieldLayout(cols, 250, 0);
    expect(layout.lineCount).toBe(2);
    const line0 = layout.placements.filter((p) => p.line === 0).length;
    const line1 = layout.placements.filter((p) => p.line === 1).length;
    expect([line0, line1]).toEqual([2, 2]);
  });

  it("wrapping preserves column order", () => {
    const cols = [
      col(100, 100),
      col(100, 100),
      col(100, 100),
      col(100, 100),
      col(100, 100),
    ];
    const layout = computeFieldLayout(cols, 250, 0);
    for (let i = 1; i < layout.placements.length; i++) {
      expect(layout.placements[i].line).toBeGreaterThanOrEqual(
        layout.placements[i - 1].line,
      );
    }
  });

  it("single oversized column overflows on its own line", () => {
    const cols = [col(100, 100), col(400, 400), col(100, 100)];
    const layout = computeFieldLayout(cols, 200, 0);
    const bigLine = layout.placements[1].line;
    expect(Math.abs(layout.placements[1].width - 400)).toBeLessThan(0.5);
    expect(layout.placements.filter((p) => p.line === bigLine)).toHaveLength(1);
  });

  it("all equal columns get equal widths", () => {
    const cols = [col(50, 100), col(50, 100), col(50, 100)];
    const layout = computeFieldLayout(cols, 600, 0);
    expect(layout.lineCount).toBe(1);
    const first = layout.placements[0].width;
    for (const p of layout.placements) {
      expect(Math.abs(p.width - first)).toBeLessThan(0.5);
    }
  });

  it("x offsets account for gaps", () => {
    const cols = [col(100, 100), col(100, 100)];
    const layout = computeFieldLayout(cols, 208, 8);
    expect(Math.abs(layout.placements[0].x - 0)).toBeLessThan(0.5);
    expect(Math.abs(layout.placements[1].x - 108)).toBeLessThan(0.5);
  });
});

describe("createLayoutMemo", () => {
  it("returns the same layout object for an unchanged rounded key", () => {
    const memo = createLayoutMemo();
    const cols = [col(50, 100), col(50, 100)];
    const a = memo(cols, 500, 16);
    // Sub-pixel change rounds to the same key → cached instance reused.
    const b = memo(cols, 500.4, 16);
    expect(b).toBe(a);
    // A meaningful width change recomputes.
    const c = memo(cols, 400, 16);
    expect(c).not.toBe(a);
  });
});

describe("computeRowLayout", () => {
  const metrics: RowMetrics = { avail: 600, gap: 10, padY: 6, emptyLineH: 20 };
  const flow = (min: number, max: number, height = 20): FlowColumn => ({
    min,
    max,
    height,
  });

  it("lays out a row with no slots as the field layout does", () => {
    const cols = [flow(200, 300, 16), flow(200, 300, 16), flow(300, 400)];
    const row = computeRowLayout(cols, [], metrics);
    const fl = computeFieldLayout(cols, metrics.avail, metrics.gap);
    expect(row.placements).toEqual(fl.placements);
    expect(row.slots).toEqual([]);
    // Two lines, each as tall as its tallest column.
    expect(fl.lineCount).toBe(2);
    expect(row.lineHeights).toEqual([16, 20]);
    expect(row.lineTops).toEqual([6, 22]);
    expect(row.rowH).toBe(36 + 12);
  });

  it("gives an empty row a line's height", () => {
    expect(computeRowLayout([], [], metrics).rowH).toBe(20 + 12);
  });

  it("puts slots at their edges and flows the rest in the width left", () => {
    const cols = [flow(100, 1000)];
    const row = computeRowLayout(
      cols,
      [
        { size: 40, place: "left" },
        { size: 30, place: "right" },
        { size: 48, place: "left" },
        { size: 20, place: "right" },
      ],
      metrics,
    );
    // Left: 40 then 48, in query order; right: 30 then 20, ending at the
    // content's edge.
    expect(row.slots.map((r) => r.x)).toEqual([0, 600 - 20 - 10 - 30, 50, 580]);
    // The flow starts past the left slots and ends short of the right ones.
    expect(row.placements[0].x).toBe(40 + 10 + 48 + 10);
    expect(row.placements[0].width).toBe(600 - 108 - 70);
  });

  it("is as tall as its tallest slot, the lines centred against it", () => {
    const row = computeRowLayout(
      [flow(50, 100)],
      [
        { size: 40, place: "left" },
        { size: 64, place: "left" },
      ],
      metrics,
    );
    expect(row.rowH).toBe(64 + 12);
    expect(row.slots.map((r) => r.y)).toEqual([6 + 12, 6]);
    expect(row.lineTops).toEqual([6 + (64 - 20) / 2]);
  });

  it("centres the slots against lines taller than they are", () => {
    const row = computeRowLayout(
      [flow(400, 500), flow(400, 500)],
      [{ size: 32, place: "right" }],
      metrics,
    );
    expect(row.lineHeights).toEqual([20, 20]);
    expect(row.rowH).toBe(40 + 12);
    expect(row.slots[0].y).toBe(6 + 4);
    expect(row.lineTops).toEqual([6, 26]);
  });

  it("lays out slots alone at the slots' height", () => {
    const row = computeRowLayout([], [{ size: 40, place: "left" }], metrics);
    expect(row.rowH).toBe(40 + 12);
    expect(row.slots).toEqual([{ x: 0, y: 6, size: 40 }]);
  });

  it("makes an inline thumbnail's line at least as tall as it", () => {
    const row = computeRowLayout(
      [flow(48, 48, 48), flow(100, 200)],
      [],
      metrics,
    );
    expect(row.placements[0].width).toBeGreaterThanOrEqual(48);
    expect(row.lineHeights).toEqual([48]);
    expect(row.rowH).toBe(48 + 12);
  });
});

describe("createRowLayoutMemo", () => {
  it("recomputes only when what it's given changes", () => {
    const memo = createRowLayoutMemo();
    const m: RowMetrics = { avail: 600, gap: 10, padY: 6, emptyLineH: 20 };
    const cols: FlowColumn[] = [{ min: 50, max: 100, height: 20 }];
    const a = memo(cols, [{ size: 40, place: "left" }], m);
    expect(memo([...cols], [{ size: 40, place: "left" }], { ...m })).toBe(a);
    expect(memo(cols, [{ size: 40, place: "right" }], m)).not.toBe(a);
    expect(memo([{ min: 50, max: 100, height: 26 }], [], m)).not.toBe(a);
  });
});
