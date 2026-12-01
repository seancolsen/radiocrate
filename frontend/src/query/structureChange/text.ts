// What the review of a structure change says (`StructureChangeModal`), in
// English: the change, each record of stored Querydown it reaches, and what
// can be done about the ones it breaks. See `plan.ts` for the plan itself.
//
// Tables are named as the app names them (`tableLabel`), and their records by
// their nouns (`entityNames.ts`) where the app has one.

import type { TableQuerydownSetting } from "api-client";
import { nounFor, pluralOrRaw } from "../entityNames";
import { tableLabel } from "../schema";
import { countLabel } from "../structure";
import type {
  BrokenLine,
  DependentInfo,
  PieceName,
  PlanNode,
  StructureChange,
  StructurePlan,
  StructureTarget,
} from "./types";

/** “name”, in curly quotes. */
const quoted = (name: string): string => `“${name}”`;

/** What a change does, as a verb: "Rename", "Delete" (a table or a column,
 * whose data goes with it) or "Remove" (a definition). */
export function changeVerb(change: StructureChange): string {
  if (change.kind === "rename") return "Rename";
  const kind = change.target.kind;
  return kind === "table" || kind === "column" ? "Delete" : "Remove";
}

const TARGET_NOUNS: Record<StructureTarget["kind"], string> = {
  table: "table",
  column: "column",
  computedColumn: "computed column",
  customComparison: "custom comparison",
};

/** The dialog's title: "Rename table", "Delete column", "Remove computed
 * column". */
export function structureChangeTitle(change: StructureChange): string {
  return `${changeVerb(change)} ${TARGET_NOUNS[change.target.kind]}`;
}

/** What the confirm button says while the change is being made. */
export function applyingLabel(change: StructureChange): string {
  const verb = changeVerb(change);
  return `${verb.slice(0, -1)}ing…`;
}

/** A target's own name: a table's, or the column's, computed column's or
 * comparison's within its table. */
function targetName(target: StructureTarget): string {
  switch (target.kind) {
    case "table":
      return tableLabel(target.table);
    case "column":
      return target.column;
    case "computedColumn":
    case "customComparison":
      return target.name;
  }
}

/** The sentence the dialog opens with, naming the change. A table's deletion
 * says how many records go with it, when `recordCount` knows. */
export function structureChangeLead(
  change: StructureChange,
  recordCount: number | null = null,
): string {
  const target = change.target;
  const name = targetName(target);
  const table = tableLabel(target.table);
  if (change.kind === "rename") {
    const noun = TARGET_NOUNS[target.kind];
    return target.kind === "table"
      ? `Rename the table ${name} to ${change.newName}?`
      : `Rename the ${noun} ${name} of ${table} to ${change.newName}?`;
  }
  const every = nounFor(target.table, 1) ?? table;
  switch (target.kind) {
    case "table":
      return recordCount !== null && recordCount > 0
        ? `Delete the table ${name} and its ${countLabel(recordCount, "record", "records")}? This can’t be undone.`
        : `Delete the table ${name}? This can’t be undone.`;
    case "column":
      return `Delete ${name} from every ${every}? What it holds is lost. This can’t be undone.`;
    case "computedColumn":
      return `Remove ${quoted(name)} from every ${every}?`;
    case "customComparison":
      return `Remove ${quoted(name)} from ${table}?`;
  }
}

/** What the dialog says while the change is checked. */
export const CHECKING_TEXT = "Checking saved Querydown…";

/** {@link CHECKING_TEXT}, with how far the check has got once it's under
 * way: "Checking saved Querydown… 12 of 62". */
export function checkingText(
  progress: { done: number; total: number } | null,
): string {
  return progress === null || progress.total === 0
    ? CHECKING_TEXT
    : `${CHECKING_TEXT} ${progress.done} of ${progress.total}`;
}

/** What the dialog says when the change reaches nothing: how much it was
 * checked against. */
export function nothingAffectedText(checked: number): string {
  return checked === 0
    ? "Nothing refers to it. There’s no saved Querydown to check."
    : `Nothing refers to it. Checked ${countLabel(checked, "piece", "pieces")} of saved Querydown.`;
}

const SETTING_NAMES: Record<TableQuerydownSetting, string> = {
  defaultTextSearch: "Text search",
  linkedRecordComparison: "Linked record comparison",
  recordPickerSorting: "Record picker sort",
  recordPickerDisplay: "Record picker display",
};

/** How a dependent is named in a line: "Query “Favorites”", "Computed column
 * track.decade", "Your Querydown prelude". */
export function dependentName(dependent: DependentInfo): string {
  switch (dependent.kind) {
    case "query":
      return `Query ${quoted(dependent.name)}`;
    case "playlist":
      return `Playlist ${quoted(dependent.name)}`;
    case "page":
      return dependent.name === ""
        ? "Unsaved page"
        : `Unsaved page ${quoted(dependent.name)}`;
    case "preset":
      return `Preset ${quoted(dependent.name)} (${dependent.section}, ${tableLabel(dependent.table)})`;
    case "computed":
      return `Computed column ${tableLabel(dependent.table)}.${dependent.name}`;
    case "comparison":
      return `Custom comparison ${tableLabel(dependent.table)}.${dependent.name}`;
    case "setting":
      return `${SETTING_NAMES[dependent.setting]} of ${tableLabel(dependent.table)}`;
    case "field": {
      const field = dependent.field;
      const label =
        "columnName" in field
          ? field.columnName
          : "multiLink" in field
            ? pluralOrRaw(tableLabel(field.multiLink.relatedTableName))
            : "computedColumn" in field
              ? field.computedColumn
              : "query";
      return `Field ${quoted(label)} of ${tableLabel(dependent.table)}`;
    }
    case "contextual":
      return `Contextual query ${quoted(dependent.name)} on ${tableLabel(dependent.table)}`;
    case "prelude":
      return "Your Querydown prelude";
  }
}

const PIECE_NAMES: Record<PieceName, string> = {
  filter: "filter",
  sort: "sort",
  display: "display",
  full: "query",
  definition: "definition",
  base: "base table",
};

/** A piece, as a line names it: "filter", "base table". */
export const pieceName = (piece: PieceName): string => PIECE_NAMES[piece];

/** "filter", "filter and sort", "filter, sort and display". */
function listed(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** What an updated line says after the name: "Updated: filter and sort". */
export function updatedText(pieces: readonly { piece: PieceName }[]): string {
  return `Updated: ${listed(pieces.map((p) => pieceName(p.piece)))}`;
}

/** A reason from Querydown, as prose: without the backticks it quotes names
 * in. */
export const reasonText = (reason: string): string =>
  reason.replaceAll("`", "");

/** What a broken line says after the name. */
export function brokenText(line: BrokenLine): string {
  return `Will stop working: ${reasonText(line.reason)}`;
}

/** The label of a broken line's checkbox, or `null` when there's nothing to
 * be done about it. */
export function remedyLabel(line: BrokenLine): string | null {
  const dependent = line.dependent;
  switch (line.remedy) {
    case null:
      return null;
    case "delete":
      return dependent.kind === "preset"
        ? "Delete the preset"
        : dependent.kind === "contextual"
          ? "Delete the contextual query"
          : "Delete the query";
    case "remove":
      return dependent.kind === "comparison"
        ? "Remove the custom comparison"
        : "Remove the computed column";
    case "reset":
      return "Reset to the default";
    case "clearSection": {
      const sections = line.pieces
        .map((p) => p.piece)
        .filter((p) => p === "filter" || p === "sort" || p === "display");
      return `Clear the playlist’s ${listed([...new Set(sections)])}`;
    }
  }
}

/** What a line says of a record that loses its reference to a deleted
 * preset: "Stops using it (filter)". */
export function dereferencedNote(sections: readonly string[]): string {
  return `Stops using it (${sections.join(", ")})`;
}

/** The broken lines in `node`'s tree whose remedy isn't ticked: what the
 * change will leave not working. */
export function brokenLeft(node: PlanNode): number {
  let n = 0;
  for (const line of node.lines) {
    if (line.kind !== "broken") continue;
    if (!line.chosen) n++;
    else if (line.child) n += brokenLeft(line.child);
  }
  return n;
}

/** The footer's note on what will stop working, or `null` for nothing. */
export function brokenLeftText(plan: StructurePlan): string | null {
  const n = brokenLeft(plan.root);
  return n === 0 ? null : `${n.toLocaleString("en-US")} will stop working`;
}

/** Whether a plan changes and breaks nothing. What it couldn't check because
 * it's already broken doesn't count: that's left as it is either way, so a
 * rename needn't stop to say so. (What goes with a dropped table is still
 * shown, but for a rename there's none.) */
export function nothingAffected(plan: StructurePlan): boolean {
  return plan.root.lines.length === 0;
}

/** The heading over what the server drops along with a table or column. */
export const GOES_WITH_TEXT = "Going with it:";

/** The heading over what couldn't be checked. */
export const ALREADY_BROKEN_TEXT = "Already not working, so not checked:";
