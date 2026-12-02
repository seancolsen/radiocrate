// Which columns "Export results data" leaves out, remembered by display preset.
//
// A user who exports a subset of a page's columns is likely to want the same
// subset next time, from any query that lays its columns out with the same
// display preset. So the dialog remembers, per display preset, the columns
// left out of the last export, and starts the next export from that preset
// with them left out again. A page whose display isn't a saved preset — custom
// display conditions, or a full query — has nothing to remember it by, and
// always starts with every column in.
//
// Result columns have no names a user wrote (see `exportCsv.ts`), so a column
// is known by its position among the visible ones: "Column 2" in the dialog.
// That only means the same thing while the preset lays out the same number of
// columns. When the count changes (the preset was edited), the positions no
// longer line up with what the user picked, and the remembered choice is set
// aside: every column starts in. It's left out columns that are stored rather
// than the ones kept in, so the default — all of them — is no entry at all.

import type { SectionContent } from "./definition";

/** What's remembered for one display preset. */
export interface RememberedColumns {
  /** How many visible columns the preset laid out when it was remembered. */
  columns: number;
  /** The positions, among the visible columns, left out of the export. */
  unchecked: number[];
}

/** Every display preset's remembered columns, by preset id. */
export type RememberedColumnsByPreset = Readonly<
  Record<string, RememberedColumns>
>;

/** The saved display preset a page's columns are remembered by: the preset its
 * display section refers to. `null` for custom display conditions, and for a
 * full query, whose sections go unused. */
export function exportColumnsKey(def: {
  display: SectionContent;
  full?: string | null;
}): string | null {
  if (def.full != null) return null;
  return "preset" in def.display ? def.display.preset : null;
}

/** Whether `value` is a non-negative whole number. */
function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** One preset's entry as read from storage, or `null` when it isn't one: a
 * column count and at least one position left out, each inside it. */
function parseEntry(value: unknown): RememberedColumns | null {
  if (typeof value !== "object" || value === null) return null;
  const { columns, unchecked } = value as Record<string, unknown>;
  if (!isCount(columns) || !Array.isArray(unchecked)) return null;
  const positions = [
    ...new Set(unchecked.filter((p) => isCount(p) && p < columns)),
  ].sort((a, b) => a - b);
  return positions.length > 0 ? { columns, unchecked: positions } : null;
}

/** The remembered columns stored as `raw` (JSON, or `null` for nothing
 * stored). Anything unreadable, whole or in part, is dropped. */
export function parseRememberedColumns(
  raw: string | null,
): RememberedColumnsByPreset {
  if (raw === null) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {};
  }
  const out: Record<string, RememberedColumns> = {};
  for (const [preset, value] of Object.entries(parsed)) {
    const entry = parseEntry(value);
    if (entry) out[preset] = entry;
  }
  return out;
}

/** The columns of `visible` (by `ResultColumn.index`) to start an export with
 * left out, given what was remembered for its display preset. None when
 * nothing was, or when the preset now lays out a different number of
 * columns. */
export function rememberedExclusions(
  remembered: RememberedColumns | undefined,
  visible: readonly { index: number }[],
): number[] {
  if (!remembered || remembered.columns !== visible.length) return [];
  return remembered.unchecked.flatMap((p) => {
    const column = visible[p];
    return column ? [column.index] : [];
  });
}

/** `all` with `preset`'s entry replaced by what an export of `visible` with
 * `excluded` left out says to remember: the positions of the columns left
 * out, or no entry when every column went in. */
export function rememberExclusions(
  all: RememberedColumnsByPreset,
  preset: string,
  visible: readonly { index: number }[],
  excluded: readonly number[],
): RememberedColumnsByPreset {
  const unchecked = visible.flatMap((column, position) =>
    excluded.includes(column.index) ? [position] : [],
  );
  const next = { ...all };
  if (unchecked.length === 0) delete next[preset];
  else next[preset] = { columns: visible.length, unchecked };
  return next;
}
