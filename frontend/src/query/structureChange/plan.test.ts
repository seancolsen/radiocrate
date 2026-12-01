// Planning structure changes against the real Querydown analyzer, on the
// fixture's schema.

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import init, { QuerydownAnalyzer } from "querydown-js";
import type {
  ComputedColumnRow,
  CustomComparisonRow,
  Preset,
  Source,
} from "api-client";
import { FIXTURE_SCHEMA_JSON } from "../../dev/recordFixture";
import type { ContextualQueryRow } from "../contextualQuery";
import { BUILT_IN_CONTEXTUAL_QUERY_IDS } from "../builtIns/contextualQueries";
import {
  definitionFromStored,
  definitionToStored,
  emptyDefinition,
  type QueryDefinition,
} from "../definition";
import { fieldRefKey, type MetadataByTable } from "../fieldMetadata";
import {
  playlistDefinitionFromStored,
  playlistDefinitionToStored,
  type PlaylistDefinition,
} from "../playlist";
import { readSchemaTables } from "../schema";
import { defaultTableSettings } from "../tableSettings";
import {
  createPlanCache,
  pagesToCheck,
  planStructureChange,
  warmPlanCache,
} from "./plan";
import type {
  BrokenLine,
  PlanLine,
  PlanNode,
  StructureChange,
  StructurePlan,
  StructureWorld,
  UpdatedLine,
} from "./types";

let analyzer: QuerydownAnalyzer;

beforeAll(async () => {
  const wasm = new URL(
    "../../../vendor/querydown-js/querydown_js_bg.wasm",
    import.meta.url,
  );
  await init({ module_or_path: readFileSync(wasm) });
  analyzer = new QuerydownAnalyzer(FIXTURE_SCHEMA_JSON);
});

const TABLES = readSchemaTables(FIXTURE_SCHEMA_JSON).allTables;

function world(over: Partial<StructureWorld> = {}): StructureWorld {
  return {
    schemaJson: FIXTURE_SCHEMA_JSON,
    tables: TABLES,
    tableSettings: {},
    computedColumns: [],
    customComparisons: [],
    userPrelude: "",
    presets: [],
    sources: [],
    pages: [],
    fieldMetadata: {},
    contextualQueries: [],
    ...over,
  };
}

function query(
  id: string,
  over: Partial<QueryDefinition>,
): Pick<Source, "id" | "kind" | "name" | "definition"> {
  return {
    id,
    kind: "query",
    name: id,
    definition: definitionToStored({ ...emptyDefinition(), ...over }),
  };
}

function playlist(
  id: string,
  def: PlaylistDefinition,
): Pick<Source, "id" | "kind" | "name" | "definition"> {
  return {
    id,
    kind: "playlist",
    name: id,
    definition: playlistDefinitionToStored(def),
  };
}

function preset(over: Partial<Preset> & { id: string }): Preset {
  return {
    name: over.id,
    baseTable: "track",
    section: "filter",
    definition: "",
    filterStrategy: "querydown",
    isDefault: false,
    createdAt: 0,
    modifiedAt: 0,
    ...over,
  };
}

const computed = (
  name: string,
  expression: string | null,
  table = "track",
): ComputedColumnRow => ({
  schemaName: "main",
  tableName: table,
  name,
  expression,
});

const comparison = (
  name: string,
  expression: string,
  table = "track",
): CustomComparisonRow => ({
  schemaName: "main",
  tableName: table,
  name,
  expression,
});

const removeTitle: StructureChange = {
  kind: "remove",
  target: { kind: "column", table: "track", column: "title" },
};
const renameTitle: StructureChange = {
  kind: "rename",
  target: { kind: "column", table: "track", column: "title" },
  newName: "name",
};

/** The plan of `change`, checked to be the same with the dependency
 * prefilter as without it: every test's world is one it's compared on. */
function plan(
  w: StructureWorld,
  change: StructureChange,
  chosen: Iterable<string> = [],
): StructurePlan {
  const ticked = new Set(chosen);
  const filtered = planStructureChange(analyzer, w, change, ticked);
  const unfiltered = planStructureChange(
    analyzer,
    w,
    change,
    ticked,
    createPlanCache(),
    { prefilter: false },
  );
  expect(filtered).toEqual(unfiltered);
  return filtered;
}

const line = (node: PlanNode, id: string): PlanLine | undefined =>
  node.lines.find((l) => l.dependent.id === id);

function updated(node: PlanNode, id: string): UpdatedLine {
  const found = line(node, id);
  if (found?.kind !== "updated") {
    throw new Error(`${id} isn't updated: ${JSON.stringify(found)}`);
  }
  return found;
}

function broken(node: PlanNode, id: string): BrokenLine {
  const found = line(node, id);
  if (found?.kind !== "broken") {
    throw new Error(`${id} isn't broken: ${JSON.stringify(found)}`);
  }
  return found;
}

describe("renaming a column", () => {
  it("updates everything that names it", () => {
    const fieldKey = fieldRefKey({
      multiLink: { relatedTableName: "track", fkColumnName: "album" },
    });
    const fieldMetadata: MetadataByTable = {
      album: {
        [fieldKey]: {
          visible: true,
          order: null,
          sorting: "\\\\title",
          display: null,
        },
      },
    };
    const definition = {
      ...emptyDefinition(),
      base: "credit",
      filter: { custom: "artist.id:=@id track.title:love", presets: [] },
    };
    const contextual: ContextualQueryRow = {
      id: "cq",
      tableName: "artist",
      name: "Credits",
      definition,
    };
    const w = world({
      sources: [
        query("q", {
          base: "track",
          filter: { custom: "title:x", presets: [] },
        }),
        query("full", { base: "track", full: "#track $title" }),
        playlist("p", {
          filter: { custom: "", presets: [] },
          sort: { custom: "" },
          display: { custom: "$title" },
        }),
      ],
      presets: [preset({ id: "s", section: "sort", definition: "\\\\title" })],
      computedColumns: [computed("shout", "title|uppercase")],
      fieldMetadata,
      contextualQueries: [contextual],
      userPrelude: "#track.quiet = title|lowercase",
    });
    const result = plan(w, renameTitle);
    const root = result.root;

    expect(updated(root, "query:q").pieces).toEqual([
      { piece: "filter", before: "title:x", after: "name:x" },
    ]);
    expect(updated(root, "query:full").pieces).toEqual([
      { piece: "full", before: "#track $title", after: "#track $name" },
    ]);
    expect(updated(root, "playlist:p").pieces).toEqual([
      { piece: "display", before: "$title", after: "$name" },
    ]);
    expect(updated(root, "preset:s").pieces).toEqual([
      { piece: "sort", before: "\\\\title", after: "\\\\name" },
    ]);
    expect(updated(root, "computed:track/shout").pieces).toEqual([
      {
        piece: "definition",
        before: "title|uppercase",
        after: "name|uppercase",
      },
    ]);
    expect(updated(root, `field:album/${fieldKey}`).pieces).toEqual([
      { piece: "sort", before: "\\\\title", after: "\\\\name" },
    ]);
    expect(updated(root, "contextual:cq").pieces).toEqual([
      {
        piece: "filter",
        before: "artist.id:=@id track.title:love",
        after: "artist.id:=@id track.name:love",
      },
    ]);
    expect(updated(root, "prelude").pieces).toEqual([
      {
        piece: "definition",
        before: "#track.quiet = title|lowercase",
        after: "#track.quiet = name|lowercase",
      },
    ]);
    expect(root.lines).toHaveLength(8);

    const { rewrites, operations, sources } = result.effects;
    expect(operations).toEqual([]);
    const query1 = rewrites.find(
      (r) => r.kind === "queryDefinition" && r.id === "q",
    );
    expect(
      query1 && "definition" in query1
        ? definitionFromStored(query1.definition ?? "").filter.custom
        : null,
    ).toBe("name:x");
    const pl = rewrites.find((r) => r.kind === "playlistDefinition");
    expect(
      pl && "definition" in pl
        ? playlistDefinitionFromStored(pl.definition).display
        : null,
    ).toEqual({ custom: "$name" });
    expect(rewrites).toContainEqual({
      kind: "presetDefinition",
      id: "s",
      definition: "\\\\name",
    });
    expect(rewrites).toContainEqual({
      kind: "computedColumnExpression",
      schemaName: "main",
      tableName: "track",
      name: "shout",
      expression: "name|uppercase",
    });
    expect(rewrites).toContainEqual({
      kind: "fieldQuerydown",
      schemaName: "main",
      tableName: "album",
      field: {
        multiLink: { relatedTableName: "track", fkColumnName: "album" },
      },
      sorting: "\\\\name",
      display: null,
    });
    expect(rewrites).toContainEqual({
      kind: "contextualQuery",
      id: "cq",
      definition: definitionToStored({
        ...definition,
        filter: { custom: "artist.id:=@id track.name:love", presets: [] },
      }),
    });
    expect(rewrites).toContainEqual({
      kind: "prelude",
      text: "#track.quiet = name|lowercase",
    });
    expect(sources.map((s) => s.id).sort()).toEqual(["full", "p", "q"]);
  });

  it("updates a table's text search setting, keeping its row's name", () => {
    const w = world({
      tableSettings: {
        track: { ...defaultTableSettings(), defaultTextSearch: "title:@x" },
      },
    });
    const result = plan(w, renameTitle);
    expect(
      updated(result.root, "setting:track/defaultTextSearch").pieces,
    ).toEqual([{ piece: "definition", before: "title:@x", after: "name:@x" }]);
    expect(result.effects.rewrites).toEqual([
      {
        kind: "tableQuerydown",
        schemaName: "main",
        tableName: "track",
        setting: "defaultTextSearch",
        text: "name:@x",
      },
    ]);
  });
});

describe("removing a column used by a computed column", () => {
  const w = world({
    computedColumns: [computed("shout", "title|uppercase")],
    sources: [query("q", { base: "track", display: { custom: "$id $shout" } })],
  });

  it("updates the query at the root, and the column breaks, unchosen", () => {
    const result = plan(w, removeTitle);
    expect(updated(result.root, "query:q").pieces).toEqual([
      { piece: "display", before: "$id $shout", after: "$id" },
    ]);
    const column = broken(result.root, "computed:track/shout");
    expect(column.remedy).toBe("remove");
    expect(column.chosen).toBe(false);
    expect(column.child).toBeUndefined();
    expect(column.reason).toBe(
      "Its definition can't do without the column `track.title`.",
    );
    expect(result.effects.operations).toEqual([]);
    expect(
      result.effects.rewrites.filter(
        (r) => r.kind === "computedColumnExpression",
      ),
    ).toEqual([]);
  });

  it("nests the query under the column's removal, when chosen", () => {
    const result = plan(w, removeTitle, ["computed:track/shout"]);
    const column = broken(result.root, "computed:track/shout");
    expect(column.chosen).toBe(true);
    expect(column.child?.change).toEqual({
      kind: "remove",
      target: { kind: "computedColumn", table: "track", name: "shout" },
    });
    expect(updated(column.child!, "query:q").pieces).toEqual([
      { piece: "display", before: "$id $shout", after: "$id" },
    ]);
    expect(line(result.root, "query:q")).toBeUndefined();
    expect(result.effects.operations).toEqual([
      {
        op: "dropComputedColumn",
        schemaName: "main",
        tableName: "track",
        name: "shout",
      },
    ]);
    // Dropped by the operation, so never rewritten.
    expect(result.effects.rewrites).toEqual([
      {
        kind: "queryDefinition",
        id: "q",
        definition: definitionToStored({
          ...emptyDefinition(),
          base: "track",
          display: { custom: "$id" },
        }),
      },
    ]);
  });

  it("resets an override of the app's computed column instead", () => {
    const result = plan(
      world({ computedColumns: [computed("year", "title|length")] }),
      removeTitle,
      ["computed:track/year"],
    );
    const column = broken(result.root, "computed:track/year");
    expect(column.remedy).toBe("reset");
    expect(result.effects.rewrites).toEqual([
      {
        kind: "computedColumnExpression",
        schemaName: "main",
        tableName: "track",
        name: "year",
        expression: null,
      },
    ]);
  });
});

describe("removing the table an override of the app's contextual query lists", () => {
  const id = BUILT_IN_CONTEXTUAL_QUERY_IDS.artistAlbums;
  const removePlay: StructureChange = {
    kind: "remove",
    target: { kind: "table", table: "play" },
  };
  const w = world({
    contextualQueries: [
      {
        id,
        tableName: "artist",
        name: "records",
        definition: {
          ...emptyDefinition(),
          base: "play",
          filter: { custom: "track:x", presets: [] },
        },
      },
    ],
  });

  it("resets it to the app's query, keeping the user's name", () => {
    const unchosen = plan(w, removePlay);
    const found = broken(unchosen.root, `contextual:${id}`);
    expect(found.remedy).toBe("reset");
    expect(found.dependent).toMatchObject({
      kind: "contextual",
      name: "records",
      table: "artist",
      builtIn: true,
    });
    expect(unchosen.effects.rewrites).toEqual([]);

    const chosen = plan(w, removePlay, [`contextual:${id}`]);
    expect(chosen.effects.rewrites).toEqual([
      { kind: "contextualQuery", id, definition: null },
    ]);
  });

  it("has nothing to reset when the user has only renamed it", () => {
    const renamed = world({
      contextualQueries: [
        { id, tableName: "artist", name: "records", definition: null },
      ],
    });
    expect(
      line(plan(renamed, removePlay).root, `contextual:${id}`),
    ).toBeUndefined();
  });
});

describe("removing a table", () => {
  const change: StructureChange = {
    kind: "remove",
    target: { kind: "table", table: "play" },
  };

  it("breaks a query based on it, even with nothing in its sections", () => {
    const w = world({ sources: [query("q", { base: "play" })] });
    const unchosen = plan(w, change);
    const q = broken(unchosen.root, "query:q");
    expect(q.remedy).toBe("delete");
    expect(q.reason).toBe("Its base table is being deleted.");
    expect(unchosen.effects.rewrites).toEqual([]);

    const chosen = plan(w, change, ["query:q"]);
    expect(chosen.effects.rewrites).toEqual([{ kind: "deleteQuery", id: "q" }]);
    expect(chosen.effects.sources).toEqual([
      { id: "q", kind: "query", deleted: true },
    ]);
  });

  it("lists what goes with the table, and doesn't check it", () => {
    const w = world({
      computedColumns: [computed("late", "timestamp|hour", "play")],
      customComparisons: [comparison("night", "timestamp:>@x", "play")],
    });
    const result = plan(w, change);
    expect(result.goesWith.map((g) => g.id)).toEqual([
      "computed:play/late",
      "comparison:play/night",
    ]);
    expect(result.root.lines).toEqual([]);
  });
});

describe("renaming a table", () => {
  it("rewrites a builder query's base and a definition's head", () => {
    const change: StructureChange = {
      kind: "rename",
      target: { kind: "table", table: "play" },
      newName: "listen",
    };
    const w = world({
      sources: [
        query("q", { base: "play", filter: { custom: "", presets: [] } }),
      ],
      computedColumns: [computed("hour", "timestamp|hour", "play")],
      customComparisons: [comparison("played", "++#play{timestamp:>@x}")],
    });
    const result = plan(w, change);
    expect(updated(result.root, "query:q").pieces).toEqual([
      { piece: "base", before: "play", after: "listen" },
    ]);
    // Only its head names the table: nothing to write.
    expect(line(result.root, "computed:play/hour")).toBeUndefined();
    expect(updated(result.root, "comparison:track/played").pieces).toEqual([
      {
        piece: "definition",
        before: "++#play{timestamp:>@x}",
        after: "++#listen{timestamp:>@x}",
      },
    ]);
    expect(result.effects.rewrites).toContainEqual({
      kind: "queryDefinition",
      id: "q",
      definition: definitionToStored({ ...emptyDefinition(), base: "listen" }),
    });
  });
});

describe("deleting a preset", () => {
  const w = world({
    presets: [preset({ id: "d", section: "display", definition: "$title" })],
    sources: [
      query("q", {
        base: "track",
        filter: { custom: "", presets: [] },
        display: { preset: "d" },
      }),
    ],
  });

  it("is offered for a preset the change breaks", () => {
    const result = plan(w, removeTitle);
    const p = broken(result.root, "preset:d");
    expect(p.remedy).toBe("delete");
    expect(p.reason).toMatch(/last of its query's result columns/);
    expect(line(result.root, "query:q")).toBeUndefined();
  });

  it("strips the references to it from what used it", () => {
    const result = plan(w, removeTitle, ["preset:d"]);
    const p = broken(result.root, "preset:d");
    expect(p.child?.lines).toEqual([
      {
        kind: "dereferenced",
        dependent: { id: "query:q", kind: "query", sourceId: "q", name: "q" },
        sections: ["display"],
      },
    ]);
    expect(result.effects.rewrites).toEqual([
      {
        kind: "queryDefinition",
        id: "q",
        definition: definitionToStored({ ...emptyDefinition(), base: "track" }),
      },
      { kind: "deletePreset", id: "d" },
    ]);
  });
});

describe("what's left alone", () => {
  it("reports code that doesn't compile now, and doesn't modify it", () => {
    const w = world({
      sources: [
        query("q", {
          base: "track",
          filter: { custom: "nope:x title:y", presets: [] },
        }),
      ],
    });
    const result = plan(w, renameTitle);
    expect(result.root.lines).toEqual([]);
    expect(result.alreadyBroken).toEqual([
      {
        dependent: { id: "query:q", kind: "query", sourceId: "q", name: "q" },
        piece: "filter",
        reason: expect.stringContaining("nope") as string,
        inPrelude: false,
      },
    ]);
    expect(result.effects.rewrites).toEqual([]);
  });

  it("skips a basic-text filter", () => {
    const w = world({
      sources: [
        query("q", {
          base: "track",
          filter: { custom: "title", presets: [], strategy: "basic_text" },
        }),
      ],
      presets: [
        preset({ id: "b", definition: "title", filterStrategy: "basic_text" }),
      ],
    });
    const result = plan(w, removeTitle);
    expect(result.root.lines).toEqual([]);
    expect(result.alreadyBroken).toEqual([]);
  });

  it("says nothing uses it, having checked everything", () => {
    const w = world({
      sources: [query("q", { base: "track", display: { custom: "$id" } })],
      presets: [preset({ id: "p", definition: "rating.value:>1" })],
    });
    const result = plan(w, removeTitle);
    expect(result.root.lines).toEqual([]);
    expect(result.checkedCount).toBeGreaterThan(0);
    expect(result.effects).toEqual({
      operations: [],
      rewrites: [],
      pages: [],
      sources: [],
    });
  });
});

describe("open pages", () => {
  it("checks only those the database doesn't hold", () => {
    const saved = { ...emptyDefinition(), base: "track" };
    const live = { ...saved, display: { custom: "$title" } };
    const pages = pagesToCheck([
      {
        kind: "query",
        id: "a",
        name: "A",
        persisted: true,
        saved,
        live: saved,
      },
      { kind: "query", id: "b", name: "B", persisted: true, saved, live },
      {
        kind: "query",
        id: "c",
        name: "",
        persisted: false,
        saved,
        live: saved,
      },
    ]);
    expect(pages.map((p) => p.tabId)).toEqual(["b", "c"]);

    const result = plan(world({ pages }), renameTitle);
    expect(updated(result.root, "page:b").dependent).toMatchObject({
      kind: "page",
      pageKind: "query",
    });
    expect(result.effects.pages).toEqual([
      { tabId: "b", live: { ...live, display: { custom: "$name" } } },
    ]);
  });
});

describe("the cache", () => {
  it("answers a second plan without the analyzer", () => {
    const w = world({
      sources: [query("q", { base: "track", display: { custom: "$title" } })],
    });
    const cache = createPlanCache();
    const first = planStructureChange(
      analyzer,
      w,
      renameTitle,
      new Set(),
      cache,
    );
    const refusing = {
      modify: () => {
        throw new Error("Not cached");
      },
      analyze: () => {
        throw new Error("Not cached");
      },
    };
    const second = planStructureChange(
      refusing,
      w,
      renameTitle,
      new Set(),
      cache,
    );
    expect(second.root).toEqual(first.root);
  });
});

describe("remedies that keep the record", () => {
  it("rewrites a playlist's other sections when its broken one is cleared", () => {
    const w = world({
      sources: [
        playlist("p", {
          filter: { custom: "title:x track_number:1", presets: [] },
          sort: { custom: "" },
          display: { custom: "$title" },
        }),
      ],
    });
    const unchosen = plan(w, removeTitle);
    expect(broken(unchosen.root, "playlist:p").updated).toBeUndefined();
    expect(unchosen.effects.rewrites).toEqual([]);

    const result = plan(w, removeTitle, ["playlist:p"]);
    const p = broken(result.root, "playlist:p");
    expect(p.pieces.map((x) => x.piece)).toEqual(["display"]);
    expect(p.updated).toEqual([
      {
        piece: "filter",
        before: "title:x track_number:1",
        after: "track_number:1",
      },
    ]);
    const pl = result.effects.rewrites.find(
      (r) => r.kind === "playlistDefinition",
    );
    expect(
      pl && "definition" in pl
        ? playlistDefinitionFromStored(pl.definition)
        : null,
    ).toEqual({
      filter: { custom: "track_number:1", presets: [] },
      sort: { custom: "" },
      display: { custom: "" },
    });
  });

  it("rewrites a field's sort when its broken display is reset", () => {
    const field = {
      multiLink: { relatedTableName: "track", fkColumnName: "album" },
    };
    const key = fieldRefKey(field);
    const w = world({
      fieldMetadata: {
        album: {
          [key]: {
            visible: true,
            order: null,
            sorting: "\\\\title \\\\id",
            display: "$title",
          },
        },
      },
    });
    const result = plan(w, removeTitle, [`field:album/${key}`]);
    expect(broken(result.root, `field:album/${key}`).updated).toEqual([
      { piece: "sort", before: "\\\\title \\\\id", after: "\\\\id" },
    ]);
    expect(result.effects.rewrites).toEqual([
      {
        kind: "fieldQuerydown",
        schemaName: "main",
        tableName: "album",
        field,
        sorting: "\\\\id",
        display: null,
      },
    ]);
  });
});

describe("chained computed columns", () => {
  const w = world({
    computedColumns: [
      computed("shout", "title|uppercase"),
      computed("shout2", "shout|lowercase"),
    ],
  });

  it("show the second once, under the first's removal, both ticked", () => {
    const result = plan(w, removeTitle, [
      "computed:track/shout",
      "computed:track/shout2",
    ]);
    expect(line(result.root, "computed:track/shout2")).toBeUndefined();
    const shout = broken(result.root, "computed:track/shout");
    const shout2 = broken(shout.child!, "computed:track/shout2");
    expect(shout2.chosen).toBe(true);
    expect(result.effects.operations.map((o) => o.name)).toEqual([
      "shout2",
      "shout",
    ]);
  });

  it("show the second once, under the first's removal, only it ticked", () => {
    const result = plan(w, removeTitle, ["computed:track/shout"]);
    expect(line(result.root, "computed:track/shout2")).toBeUndefined();
    const shout = broken(result.root, "computed:track/shout");
    expect(broken(shout.child!, "computed:track/shout2").chosen).toBe(false);
  });
});

describe("renaming a computed column", () => {
  it("never checks the column itself, in any step", () => {
    // Renaming `loud` to `noisy` breaks the column of that name, whose
    // removal `loud` uses: but `loud` is the change's own, so the removal's
    // step leaves it out, and nothing drops it ahead of its rename.
    const w = world({
      computedColumns: [
        computed("noisy", "title|length"),
        computed("loud", "noisy|plus(1)"),
      ],
    });
    const result = plan(
      w,
      {
        kind: "rename",
        target: { kind: "computedColumn", table: "track", name: "loud" },
        newName: "noisy",
      },
      ["computed:track/noisy", "computed:track/loud"],
    );
    const noisy = broken(result.root, "computed:track/noisy");
    expect(noisy.reason).toMatch(/is taken/);
    expect(noisy.child?.lines).toEqual([]);
    expect(line(result.root, "computed:track/loud")).toBeUndefined();
    expect(result.effects.operations).toEqual([
      {
        op: "dropComputedColumn",
        schemaName: "main",
        tableName: "track",
        name: "noisy",
      },
    ]);
  });
});

describe("the dependency prefilter", () => {
  it("modifies what the target reaches implicitly, as without it", () => {
    const w = world({
      userPrelude: "@t = title",
      sources: [
        // The app's text search on tracks searches titles.
        query("search", {
          base: "track",
          filter: { custom: "love", presets: [] },
        }),
        // An album compared by its title, the app's linked record comparison.
        query("linked", {
          base: "credit",
          filter: { custom: "track.album:x", presets: [] },
        }),
        query("constant", { base: "track", display: { custom: "$id $@t" } }),
        query("reverse", {
          base: "track",
          display: { custom: "$id $#credit" },
        }),
        query("other", { base: "artist", display: { custom: "$name" } }),
        query("plays", { base: "artist", display: { custom: "$name $#play" } }),
        // A join table, passed through without being named.
        query("tags", {
          base: "track",
          display: { custom: "$id $#tag.name%list" },
        }),
        playlist("p", {
          filter: { custom: "", presets: [] },
          sort: { custom: "\\\\id" },
          display: { custom: "$id" },
        }),
      ],
    });
    for (const change of [
      removeTitle,
      renameTitle,
      {
        kind: "remove",
        target: { kind: "column", table: "album", column: "title" },
      },
      {
        kind: "remove",
        target: { kind: "column", table: "credit", column: "track" },
      },
      // A key, which links lead to without naming it.
      {
        kind: "remove",
        target: { kind: "column", table: "track", column: "id" },
      },
      // Tables, reached by name, by a link, or as a section's base.
      { kind: "remove", target: { kind: "table", table: "play" } },
      { kind: "remove", target: { kind: "table", table: "track_tag" } },
      {
        kind: "rename",
        target: { kind: "table", table: "track_tag" },
        newName: "tagging",
      },
      { kind: "remove", target: { kind: "table", table: "track" } },
      { kind: "remove", target: { kind: "table", table: "album" } },
      {
        kind: "rename",
        target: { kind: "table", table: "role" },
        newName: "part",
      },
      // A column no code names, by its words alone.
      {
        kind: "remove",
        target: { kind: "column", table: "track", column: "disc_number" },
      },
      {
        kind: "rename",
        target: { kind: "table", table: "credit" },
        newName: "credits",
      },
    ] satisfies StructureChange[]) {
      plan(w, change);
    }
  }, 30_000);

  it("refuses a name that's taken everywhere, as without it", () => {
    const w = world({
      sources: [query("q", { base: "artist", display: { custom: "$name" } })],
      computedColumns: [computed("shout", "title|uppercase")],
    });
    const result = plan(w, {
      kind: "rename",
      target: { kind: "column", table: "track", column: "title" },
      newName: "album",
    });
    expect(broken(result.root, "query:q").reason).toMatch(/is taken/);
  });

  it("modifies only the pieces that depend on the target", () => {
    const w = world({
      sources: [
        query("a", { base: "track", display: { custom: "$title" } }),
        query("b", { base: "track", display: { custom: "$id" } }),
        query("c", { base: "artist", display: { custom: "$name" } }),
      ],
      presets: [preset({ id: "p", definition: "rating.value:>1" })],
    });
    let modified = 0;
    const counting = {
      modify: (...args: Parameters<QuerydownAnalyzer["modify"]>) => {
        modified++;
        return analyzer.modify(...args);
      },
      analyze: (...args: Parameters<QuerydownAnalyzer["analyze"]>) =>
        analyzer.analyze(...args),
    };
    planStructureChange(
      counting,
      w,
      { ...renameTitle, newName: "heading" },
      new Set(),
    );
    // The one piece naming the column, and the check that its new name
    // isn't taken.
    expect(modified).toBe(2);
  });
});

describe("warming the cache", () => {
  const w = world({
    sources: [
      query("a", { base: "track", display: { custom: "$title" } }),
      query("b", { base: "track", display: { custom: "$id" } }),
    ],
  });

  it("works out every piece's dependencies ahead of a plan", async () => {
    const cache = createPlanCache();
    const progress: [number, number][] = [];
    await warmPlanCache(analyzer, w, cache, {
      onProgress: (done, total) => progress.push([done, total]),
    });
    expect(progress[0]).toEqual([0, 2]);
    expect(progress.at(-1)).toEqual([2, 2]);
    const analyzing = {
      modify: (...args: Parameters<QuerydownAnalyzer["modify"]>) =>
        analyzer.modify(...args),
      analyze: () => {
        throw new Error("Not warmed");
      },
    };
    const result = planStructureChange(
      analyzing,
      w,
      removeTitle,
      new Set(),
      cache,
    );
    expect(result.root).toEqual(plan(w, removeTitle).root);
  });

  it("makes the change's first step, given the change", async () => {
    const cache = createPlanCache();
    await warmPlanCache(analyzer, w, cache, { change: renameTitle });
    const cold = {
      modify: () => {
        throw new Error("Not warmed");
      },
      analyze: () => {
        throw new Error("Not warmed");
      },
    };
    const result = planStructureChange(cold, w, renameTitle, new Set(), cache);
    expect(result.root).toEqual(plan(w, renameTitle).root);
  });

  it("stops when aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      warmPlanCache(analyzer, w, createPlanCache(), {
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });
});
