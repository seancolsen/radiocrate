import { describe, expect, it } from "vitest";
import {
  applyingLabel,
  brokenLeftText,
  brokenText,
  changeVerb,
  dependentName,
  dereferencedNote,
  nothingAffected,
  nothingAffectedText,
  remedyLabel,
  structureChangeLead,
  structureChangeTitle,
  updatedText,
} from "./text";
import type {
  BrokenLine,
  DependentInfo,
  PlanNode,
  StructureChange,
  StructurePlan,
} from "./types";

const renameTable: StructureChange = {
  kind: "rename",
  target: { kind: "table", table: "concert" },
  newName: "gig",
};
const dropTable: StructureChange = {
  kind: "remove",
  target: { kind: "table", table: "/live/concert" },
};
const dropColumn: StructureChange = {
  kind: "remove",
  target: { kind: "column", table: "track", column: "mood" },
};
const removeComputed: StructureChange = {
  kind: "remove",
  target: { kind: "computedColumn", table: "track", name: "vibe" },
};
const renameComparison: StructureChange = {
  kind: "rename",
  target: { kind: "customComparison", table: "album", name: "label" },
  newName: "imprint",
};

const query: DependentInfo = {
  id: "query:q",
  kind: "query",
  sourceId: "q",
  name: "Favorites",
};

function broken(over: Partial<BrokenLine> = {}): BrokenLine {
  return {
    kind: "broken",
    dependent: query,
    reason: "There's no column `track.mood`.",
    pieces: [{ piece: "filter", reason: "x" }],
    remedy: "delete",
    chosen: false,
    ...over,
  };
}

const plan = (root: PlanNode, over: Partial<StructurePlan> = {}) => ({
  root,
  alreadyBroken: [],
  goesWith: [],
  checkedCount: 3,
  effects: { operations: [], rewrites: [], pages: [], sources: [] },
  ...over,
});

describe("the review's words", () => {
  it("name the change", () => {
    expect(structureChangeTitle(renameTable)).toBe("Rename table");
    expect(structureChangeTitle(dropColumn)).toBe("Delete column");
    expect(structureChangeTitle(removeComputed)).toBe("Remove computed column");
    expect(structureChangeTitle(renameComparison)).toBe(
      "Rename custom comparison",
    );
    expect(changeVerb(dropTable)).toBe("Delete");
    expect(applyingLabel(dropTable)).toBe("Deleting…");
    expect(applyingLabel(renameTable)).toBe("Renaming…");
    expect(applyingLabel(removeComputed)).toBe("Removing…");
  });

  it("lead with what's changing, and what goes with a table", () => {
    expect(structureChangeLead(renameTable)).toBe(
      "Rename the table concert to gig?",
    );
    expect(structureChangeLead(renameComparison)).toBe(
      "Rename the custom comparison label of album to imprint?",
    );
    expect(structureChangeLead(dropTable, 42)).toBe(
      "Delete the table concert and its 42 records? This can’t be undone.",
    );
    expect(structureChangeLead(dropTable, 0)).toBe(
      "Delete the table concert? This can’t be undone.",
    );
    expect(structureChangeLead(dropColumn)).toBe(
      "Delete mood from every track? What it holds is lost. This can’t be undone.",
    );
    expect(structureChangeLead(removeComputed)).toBe(
      "Remove “vibe” from every track?",
    );
  });

  it("say plainly that nothing is affected", () => {
    expect(nothingAffectedText(1)).toBe(
      "Nothing refers to it. Checked 1 piece of saved Querydown.",
    );
    expect(nothingAffectedText(12)).toBe(
      "Nothing refers to it. Checked 12 pieces of saved Querydown.",
    );
    expect(nothingAffectedText(0)).toBe(
      "Nothing refers to it. There’s no saved Querydown to check.",
    );
    expect(nothingAffected(plan({ change: dropColumn, lines: [] }))).toBe(true);
    expect(
      nothingAffected(plan({ change: dropColumn, lines: [broken()] })),
    ).toBe(false);
  });

  it("name each kind of dependent", () => {
    expect(dependentName(query)).toBe("Query “Favorites”");
    expect(
      dependentName({
        id: "page:t",
        kind: "page",
        tabId: "t",
        pageKind: "query",
        name: "",
      }),
    ).toBe("Unsaved page");
    expect(
      dependentName({
        id: "preset:p",
        kind: "preset",
        presetId: "p",
        name: "Loud",
        table: "track",
        section: "filter",
      }),
    ).toBe("Preset “Loud” (filter, track)");
    expect(
      dependentName({
        id: "computed:track/x",
        kind: "computed",
        table: "track",
        name: "x",
        builtIn: false,
      }),
    ).toBe("Computed column track.x");
    expect(
      dependentName({
        id: "setting:album/recordPickerSorting",
        kind: "setting",
        table: "album",
        setting: "recordPickerSorting",
      }),
    ).toBe("Record picker sort of album");
    expect(
      dependentName({
        id: "field:album/x",
        kind: "field",
        table: "album",
        field: {
          multiLink: { relatedTableName: "track", fkColumnName: "album" },
        },
      }),
    ).toBe("Field “tracks” of album");
    expect(
      dependentName({
        id: "contextual:c",
        kind: "contextual",
        contextualId: "c",
        table: "artist",
        name: "Featured",
        builtIn: false,
      }),
    ).toBe("Contextual query “Featured” on artist");
    expect(dependentName({ id: "prelude", kind: "prelude" })).toBe(
      "Your Querydown prelude",
    );
  });

  it("say what's updated and what breaks", () => {
    expect(
      updatedText([{ piece: "filter" }, { piece: "sort" }, { piece: "base" }]),
    ).toBe("Updated: filter, sort and base table");
    expect(brokenText(broken())).toBe(
      "Will stop working: There's no column track.mood.",
    );
    expect(dereferencedNote(["filter", "sort"])).toBe(
      "Stops using it (filter, sort)",
    );
  });

  it("label each remedy", () => {
    expect(remedyLabel(broken())).toBe("Delete the query");
    expect(remedyLabel(broken({ remedy: null }))).toBeNull();
    expect(
      remedyLabel(
        broken({
          remedy: "clearSection",
          pieces: [
            { piece: "filter", reason: "x" },
            { piece: "sort", reason: "y" },
          ],
        }),
      ),
    ).toBe("Clear the playlist’s filter and sort");
    expect(
      remedyLabel(
        broken({
          dependent: {
            id: "comparison:track/x",
            kind: "comparison",
            table: "track",
            name: "x",
            builtIn: false,
          },
          remedy: "remove",
        }),
      ),
    ).toBe("Remove the custom comparison");
    expect(remedyLabel(broken({ remedy: "reset" }))).toBe(
      "Reset to the default",
    );
  });

  it("count what's left to stop working, through the tree", () => {
    const child: PlanNode = { change: removeComputed, lines: [broken()] };
    expect(
      brokenLeftText(
        plan({
          change: dropColumn,
          lines: [broken(), broken({ remedy: "remove", chosen: true, child })],
        }),
      ),
    ).toBe("2 will stop working");
    expect(brokenLeftText(plan({ change: dropColumn, lines: [] }))).toBeNull();
  });
});
