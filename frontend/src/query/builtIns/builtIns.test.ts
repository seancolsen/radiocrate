// The app's built-in defaults (specs/2026-12-built-in-defaults), held to what
// the spec asks of every one: it compiles against the app's migrated schema
// under the built-in prelude, it names only what the app locks, and its id is
// fixed and unique.
//
// `appSchema.json` is the introspection of a freshly migrated database. The
// backend test `the_frontends_app_schema_is_what_the_migrations_create` keeps
// it current.

import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import init, {
  QuerydownAnalyzer,
  type QuerydownCode,
  type QuerydownDependency,
} from "querydown-js";
import { LOCKED_TABLES, type FieldRef, type Preset } from "api-client";
import { checkFragment } from "../compile";
import { BUILT_IN_COMPUTED_COLUMNS } from "../computedColumns";
import { BUILT_IN_COMPARISONS } from "../customComparisons";
import { presetQuerydown } from "../definition";
import {
  fieldRefKey,
  isArranged,
  materializeFieldOrders,
  orderFields,
  fieldMoveOrders,
  type FieldOverride,
  type TableMetadata,
} from "../fieldMetadata";
import { readSchemaTables, schemaLinks } from "../schema";
import { defaultFields } from "../structure";
import { fieldRef } from "../recordForm";
import {
  defaultTableSettings,
  generatedPrelude,
  materializeTableOrders,
  orderTables,
  tableMoveOrders,
  tablesArranged,
  type TableSettings,
  type TableSettingsByTable,
} from "../tableSettings";
import {
  BUILT_IN_PRESETS,
  builtInDefaults,
  isBuiltInPresetId,
  isListedPreset,
  withBuiltInPresets,
} from "./presets";
import {
  BUILT_IN_FIELDS,
  builtInField,
  effectiveFieldMetadata,
  effectiveTableMetadata,
  embedOrigin,
} from "./fields";
import {
  BUILT_IN_TABLES,
  builtInPickerSetting,
  effectiveTableSettings,
  pickerOrigin,
} from "./tables";
import {
  BUILT_IN_CONTEXTUAL_QUERIES,
  BUILT_IN_CONTEXTUAL_QUERY_IDS,
  builtInContextualQuery,
  effectiveContextualQueries,
  normalizedOverride,
} from "./contextualQueries";
import { BUILT_IN_IDS } from "./index";
import {
  contextDefinitions,
  sectionText,
  type ContextualQueryRow,
} from "../contextualQuery";
import {
  definitionFromStored,
  SECTIONS,
  type QueryDefinition,
} from "../definition";

const SCHEMA_JSON = readFileSync(
  new URL("./appSchema.json", import.meta.url),
  "utf8",
);
const { allTables } = readSchemaTables(SCHEMA_JSON);
/** The prelude every built-in is written under: the app's own computed
 * columns, comparisons and table settings, and nothing of the user's. */
const PRELUDE = generatedPrelude(allTables, {}, [], []);

let analyzer: QuerydownAnalyzer;
beforeAll(async () => {
  const wasm = new URL(
    "../../../vendor/querydown-js/querydown_js_bg.wasm",
    import.meta.url,
  );
  await init({ module_or_path: readFileSync(wasm) });
  analyzer = new QuerydownAnalyzer(SCHEMA_JSON);
});

const lockedColumns = new Map(
  LOCKED_TABLES.map((t) => [`${t.schema}/${t.table}`, new Set(t.columns)]),
);
const schemaOf = (schema: readonly string[]) =>
  schema.length === 0 ? "main" : schema.join("/");
/** Whether `dep` is one of `builtIns`, or one of the hooks Querydown reads
 * from the table settings (`__querydown_linked_record_comparison`, …), which
 * the generated prelude always defines. */
const isBuiltIn = (
  builtIns: Readonly<Record<string, readonly { name: string }[]>>,
  dep: { schema: readonly string[]; table: string; name: string },
) =>
  dep.name.startsWith("__querydown_") ||
  (schemaOf(dep.schema) === "main" &&
    (builtIns[dep.table] ?? []).some((b) => b.name === dep.name));

/** What of `deps` a built-in mustn't name: anything the app doesn't lock,
 * other than its own computed columns and comparisons, and Querydown's own
 * functions (the prelude's are the app's, since no user prelude is in it). */
export function unlockedDependencies(
  deps: readonly QuerydownDependency[],
): string[] {
  const out: string[] = [];
  for (const dep of deps) {
    switch (dep.kind) {
      case "table":
        if (!lockedColumns.has(`${schemaOf(dep.schema)}/${dep.table}`)) {
          out.push(`table ${dep.table}`);
        }
        break;
      case "column": {
        const columns = lockedColumns.get(
          `${schemaOf(dep.schema)}/${dep.table}`,
        );
        if (!columns?.has(dep.column)) {
          out.push(`column ${dep.table}.${dep.column}`);
        }
        break;
      }
      case "computed-column":
        if (!isBuiltIn(BUILT_IN_COMPUTED_COLUMNS, dep)) {
          out.push(`computed column ${dep.table}.${dep.name}`);
        }
        break;
      case "custom-comparison":
        if (!isBuiltIn(BUILT_IN_COMPARISONS, dep)) {
          out.push(`comparison ${dep.table}.${dep.name}`);
        }
        break;
      default:
        break;
    }
  }
  return out;
}

/** The dependencies of `code` under the built-in prelude. */
export function dependenciesOf(code: QuerydownCode): QuerydownDependency[] {
  return (
    analyzer.analyze(PRELUDE.text, code, { dependencies: true }).dependencies ??
    []
  );
}

const KIND = {
  filter: "conditions",
  sort: "sorting",
  display: "display",
} as const;

describe("the built-in presets", () => {
  it("each compile on their table", () => {
    for (const p of BUILT_IN_PRESETS) {
      const problem = checkFragment(
        SCHEMA_JSON,
        PRELUDE,
        p.baseTable,
        p.section,
        presetQuerydown({ ...asPreset(p.id), definition: p.definition }),
        { kind: "preset", id: p.id, section: p.section },
      );
      expect(problem, p.id).toBeNull();
    }
  });

  it("name only what the app locks", () => {
    for (const p of BUILT_IN_PRESETS) {
      const deps = dependenciesOf({
        kind: KIND[p.section],
        baseTable: p.baseTable,
        code: p.definition,
      });
      expect(unlockedDependencies(deps), p.id).toEqual([]);
    }
  });

  it("are each keyed by their own table, section and a slug", () => {
    const ids = BUILT_IN_PRESETS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of BUILT_IN_PRESETS) {
      expect(p.id).toMatch(
        new RegExp(`^builtin:${p.baseTable}/${p.section}/[a-z0-9-]+$`),
      );
      expect(isBuiltInPresetId(p.id)).toBe(true);
    }
  });

  it("take at most one default sort and display per table, and retire none that's a default", () => {
    const slots = new Set<string>();
    for (const p of BUILT_IN_PRESETS) {
      if (p.retired) expect(p.isDefault, p.id).toBe(false);
      if (!p.isDefault || p.section === "filter") continue;
      const slot = `${p.baseTable}/${p.section}`;
      expect(slots.has(slot), slot).toBe(false);
      slots.add(slot);
    }
  });
});

/** Built-in `id` as a preset, as `withBuiltInPresets` lists it. */
function asPreset(id: string): Preset {
  const found = withBuiltInPresets([], {}).find((p) => p.id === id);
  if (!found) throw new Error(id);
  return found;
}

function own(over: Partial<Preset> & { id: string }): Preset {
  return {
    name: over.id,
    baseTable: "album",
    section: "sort",
    definition: "",
    filterStrategy: "querydown",
    isDefault: false,
    createdAt: 0,
    modifiedAt: 0,
    ...over,
  };
}

const ARTIST_YEAR = "builtin:album/sort/artist-year";
const YEAR = "builtin:album/sort/year";

describe("which built-in presets are defaults", () => {
  it("is the code's, with no choice of the user's", () => {
    const defaults = builtInDefaults([], {});
    expect(defaults.get(ARTIST_YEAR)).toBe(true);
    expect(defaults.get(YEAR)).toBe(false);
  });

  it("is the user's choice, where they've made one", () => {
    const defaults = builtInDefaults([], {
      [ARTIST_YEAR]: false,
      [YEAR]: true,
    });
    expect(defaults.get(ARTIST_YEAR)).toBe(false);
    expect(defaults.get(YEAR)).toBe(true);
  });

  it("gives way to the user's own default sort or display", () => {
    const mine = own({ id: "mine", isDefault: true });
    expect(builtInDefaults([mine], {}).get(ARTIST_YEAR)).toBe(false);
    // Even one the user chose, which the writes never leave beside their own.
    expect(builtInDefaults([mine], { [YEAR]: true }).get(YEAR)).toBe(false);
    // But not on another table, or in a filter, where defaults combine.
    const elsewhere = own({ id: "t", baseTable: "track", isDefault: true });
    expect(builtInDefaults([elsewhere], {}).get(ARTIST_YEAR)).toBe(true);
    const filter = own({ id: "f", section: "filter", isDefault: true });
    expect(
      builtInDefaults([filter], {
        "builtin:album/filter/added-recently": true,
      }).get("builtin:album/filter/added-recently"),
    ).toBe(true);
  });

  it("settles two built-in defaults on the one the user chose", () => {
    const defaults = builtInDefaults([], { [YEAR]: true });
    expect(defaults.get(YEAR)).toBe(true);
    expect(defaults.get(ARTIST_YEAR)).toBe(false);
  });
});

describe("the presets in use", () => {
  it("are every built-in, then the user's own", () => {
    const mine = own({ id: "mine" });
    const presets = withBuiltInPresets([mine], {});
    expect(presets).toHaveLength(BUILT_IN_PRESETS.length + 1);
    expect(presets.at(-1)).toBe(mine);
    expect(presets.find((p) => p.id === ARTIST_YEAR)).toMatchObject({
      name: "artist, year",
      baseTable: "album",
      section: "sort",
      isDefault: true,
      filterStrategy: "querydown",
    });
    expect(isListedPreset(ARTIST_YEAR)).toBe(true);
    expect(isListedPreset("mine")).toBe(true);
  });

  it("apply the user's defaults over the code's", () => {
    const mine = own({ id: "mine", isDefault: true });
    const presets = withBuiltInPresets([mine], {});
    expect(presets.find((p) => p.id === ARTIST_YEAR)?.isDefault).toBe(false);
  });
});

describe("the built-in ids", () => {
  it("are unique", () => {
    expect(new Set(BUILT_IN_IDS).size).toBe(BUILT_IN_IDS.length);
    expect(BUILT_IN_IDS).toContain(BUILT_IN_CONTEXTUAL_QUERY_IDS.albumTags);
  });
});

/** The table a built-in field's embedded records are of: a multi-link's
 * related table, or the table a linked column points at. */
function embedTable(table: string, field: FieldRef): string | undefined {
  if ("multiLink" in field) return field.multiLink.relatedTableName;
  if ("columnName" in field) {
    return schemaLinks(allTables).find(
      (l) => l.fromTable === table && l.fromColumn === field.columnName,
    )?.toTable;
  }
  return undefined;
}

const builtInFieldEntries = Object.entries(BUILT_IN_FIELDS).flatMap(
  ([table, fields]) =>
    fields.map(([field, metadata]) => ({ table, field, metadata })),
);

describe("the built-in fields", () => {
  it("are each a field of the app's own, which it locks", () => {
    const contextual = new Set<string>(
      Object.values(BUILT_IN_CONTEXTUAL_QUERY_IDS),
    );
    for (const { table, field } of builtInFieldEntries) {
      const label = `${table} ${fieldRefKey(field)}`;
      expect(lockedColumns.has(`main/${table}`), label).toBe(true);
      if ("columnName" in field) {
        expect(
          lockedColumns.get(`main/${table}`)?.has(field.columnName),
          label,
        ).toBe(true);
      } else if ("multiLink" in field) {
        const { relatedTableName, fkColumnName } = field.multiLink;
        expect(
          lockedColumns.get(`main/${relatedTableName}`)?.has(fkColumnName),
          label,
        ).toBe(true);
        expect(embedTable(relatedTableName, { columnName: fkColumnName })).toBe(
          table,
        );
      } else if ("computedColumn" in field) {
        expect(
          (BUILT_IN_COMPUTED_COLUMNS[table] ?? []).some(
            (c) => c.name === field.computedColumn,
          ),
          label,
        ).toBe(true);
      } else {
        expect(contextual.has(field.contextualQuery), label).toBe(true);
      }
    }
  });

  it("are listed once each", () => {
    const keys = builtInFieldEntries.map(
      ({ table, field }) => `${table} ${fieldRefKey(field)}`,
    );
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("show and sort embedded records with Querydown that compiles on their table", () => {
    let checked = 0;
    for (const { table, field, metadata } of builtInFieldEntries) {
      for (const [section, text] of [
        ["display", metadata.display],
        ["sort", metadata.sorting],
      ] as const) {
        if (text === undefined) continue;
        const base = embedTable(table, field);
        const label = `${table} ${fieldRefKey(field)} ${section}`;
        expect(base, label).toBeDefined();
        const problem = checkFragment(
          SCHEMA_JSON,
          PRELUDE,
          base!,
          section,
          text,
          { kind: "custom", section },
        );
        expect(problem, label).toBeNull();
        const deps = dependenciesOf({
          kind: KIND[section],
          baseTable: base!,
          code: text,
        });
        expect(unlockedDependencies(deps), label).toEqual([]);
        checked++;
      }
    }
    expect(checked).toBe(14);
  });
});

describe("the fields in force", () => {
  const TITLE: FieldRef = { columnName: "title" };
  const ID: FieldRef = { columnName: "id" };
  const CREDITS: FieldRef = {
    multiLink: { relatedTableName: "credit", fkColumnName: "track" },
  };
  const own = (over: Partial<FieldOverride>): FieldOverride => ({
    visible: null,
    order: null,
    display: null,
    sorting: null,
    ...over,
  });
  const rows = (
    entries: readonly (readonly [FieldRef, FieldOverride])[],
  ): Record<string, FieldOverride> =>
    Object.fromEntries(entries.map(([f, o]) => [fieldRefKey(f), o]));

  it("are the app's where the user has no row", () => {
    const track = effectiveTableMetadata("track", undefined);
    expect(track[fieldRefKey(ID)]).toEqual({
      visible: false,
      order: 1,
      display: null,
      sorting: null,
    });
    expect(track[fieldRefKey(CREDITS)]?.display).toBe(
      builtInField("track", CREDITS)?.display,
    );
    // A table the app has nothing for has nothing.
    expect(effectiveTableMetadata("concert", undefined)).toEqual({});
  });

  it("take each of the user's columns over the app's, leaving the rest the app's", () => {
    const track = effectiveTableMetadata(
      "track",
      rows([
        [ID, own({ visible: true })],
        [CREDITS, own({ sorting: "\\\\role" })],
      ]),
    );
    expect(track[fieldRefKey(ID)]?.visible).toBe(true);
    expect(track[fieldRefKey(CREDITS)]).toMatchObject({
      display: builtInField("track", CREDITS)?.display,
      sorting: "\\\\role",
    });
    // Blank is the user's too: it shows the key.
    const blank = effectiveTableMetadata(
      "track",
      rows([[CREDITS, own({ display: "" })]]),
    );
    expect(blank[fieldRefKey(CREDITS)]?.display).toBe("");
  });

  it("are ordered by the app until the user arranges them, then by the user alone", () => {
    const unarranged = rows([[TITLE, own({ visible: false })]]);
    expect(isArranged(unarranged)).toBe(false);
    expect(
      effectiveTableMetadata("track", unarranged)[fieldRefKey(TITLE)]?.order,
    ).toBe(2);

    const arranged = rows([[CREDITS, own({ order: 0.5 })]]);
    expect(isArranged(arranged)).toBe(true);
    const track = effectiveTableMetadata("track", arranged);
    expect(track[fieldRefKey(CREDITS)]?.order).toBe(0.5);
    // Every other field's place is the user's to give: none yet.
    expect(track[fieldRefKey(TITLE)]?.order).toBeNull();
    expect(track[fieldRefKey(ID)]).toMatchObject({
      visible: false,
      order: null,
    });
  });

  it("keep the same objects until the user's rows change", () => {
    const user = { track: rows([[TITLE, own({ visible: false })]]) };
    const all = effectiveFieldMetadata(user);
    expect(effectiveFieldMetadata(user)).toBe(all);
    expect(all.track).toBe(effectiveTableMetadata("track", user.track));
    expect(all.album).toBe(effectiveTableMetadata("album", undefined));
    // Another table's change leaves this one's object alone.
    const next = { ...user, album: rows([[TITLE, own({ visible: false })]]) };
    expect(effectiveFieldMetadata(next).track).toBe(all.track);
    expect(effectiveFieldMetadata(next).album).not.toBe(all.album);
  });

  it("tell the app's embedded records from the user's", () => {
    expect(embedOrigin("track", CREDITS, undefined)).toBe("builtIn");
    expect(embedOrigin("track", CREDITS, own({ visible: false }))).toBe(
      "builtIn",
    );
    expect(embedOrigin("track", CREDITS, own({ sorting: "\\\\x" }))).toBe(
      "customized",
    );
    expect(embedOrigin("track", TITLE, own({ display: "$x" }))).toBeNull();
  });
});

describe("arranging a table's fields", () => {
  const fields = defaultFields(allTables, "album", [], []);
  const refs = fields.map(fieldRef);
  const shown = (metadata: TableMetadata) =>
    orderFields(fields, metadata).map(fieldRef);

  it("writes the app's order with the first move, so only the moved field moves", () => {
    const app = effectiveTableMetadata("album", undefined);
    const before = shown(app);
    const [first, second, third] = before;
    const moves = fieldMoveOrders(refs, app, third, undefined, first);
    // The app's keys leave room: only the moved field needs one of its own.
    expect(moves).toHaveLength(1);
    const orders = materializeFieldOrders(refs, app, moves);
    // Every field the app places is written.
    expect(orders).toHaveLength(
      refs.filter((r) => app[fieldRefKey(r)]?.order != null).length,
    );
    const user = Object.fromEntries(
      orders.map(({ field, order }) => [
        fieldRefKey(field),
        {
          visible: null,
          order,
          display: null,
          sorting: null,
        } satisfies FieldOverride,
      ]),
    );
    expect(shown(effectiveTableMetadata("album", user))).toEqual([
      third,
      first,
      second,
      ...before.slice(3),
    ]);
  });

  it("writes nothing for a move that goes nowhere", () => {
    const app = effectiveTableMetadata("album", undefined);
    const [first, second, third] = shown(app);
    expect(
      materializeFieldOrders(
        refs,
        app,
        fieldMoveOrders(refs, app, second, first, third),
      ),
    ).toEqual([]);
  });
});

describe("the built-in tables", () => {
  const entries = Object.entries(BUILT_IN_TABLES);

  it("are each a table of the app's own, which it locks", () => {
    for (const [table] of entries) {
      expect(lockedColumns.has(`main/${table}`), table).toBe(true);
    }
  });

  it("are every one of the app's tables in `main`, each with its own place", () => {
    const main = LOCKED_TABLES.filter((t) => t.schema === "main").map(
      (t) => t.table,
    );
    expect(Object.keys(BUILT_IN_TABLES).sort()).toEqual([...main].sort());
    const orders = entries.map(([, t]) => t.order);
    expect(new Set(orders).size).toBe(orders.length);
  });

  it("open the record picker with Querydown that compiles on their table, naming only what the app locks", () => {
    let checked = 0;
    for (const [table, builtIn] of entries) {
      for (const [section, text] of [
        ["sort", builtIn.recordPickerSorting],
        ["display", builtIn.recordPickerDisplay],
      ] as const) {
        if (text === undefined) continue;
        const label = `${table} ${section}`;
        const problem = checkFragment(
          SCHEMA_JSON,
          PRELUDE,
          table,
          section,
          text,
          { kind: "custom", section },
        );
        expect(problem, label).toBeNull();
        const deps = dependenciesOf({
          kind: KIND[section],
          baseTable: table,
          code: text,
        });
        expect(unlockedDependencies(deps), label).toEqual([]);
        checked++;
      }
    }
    expect(checked).toBe(10);
  });
});

/** The user's rows, each over a row that overrides nothing. */
const tableRows = (
  over: Record<string, Partial<TableSettings>>,
): TableSettingsByTable =>
  Object.fromEntries(
    Object.entries(over).map(([table, row]) => [
      table,
      { ...defaultTableSettings(), ...row },
    ]),
  );

describe("the tables in force", () => {
  it("are the app's where the user has no row", () => {
    const tables = effectiveTableSettings({});
    expect(tables.track).toEqual({
      visible: true,
      order: -1,
      defaultTextSearch: null,
      linkedRecordComparison: null,
      recordPickerSorting: builtInPickerSetting("track", "recordPickerSorting"),
      recordPickerDisplay: builtInPickerSetting("track", "recordPickerDisplay"),
    });
    expect(tables.ignored_album?.order).toBe(8.5);
    expect(tables.artist_ignored_album?.order).toBe(9.5);
    // A table the app has nothing for has nothing.
    expect(tables.concert).toBeUndefined();
  });

  it("take each of the user's columns over the app's, leaving the rest the app's", () => {
    const tables = effectiveTableSettings(
      tableRows({
        track: { visible: false, recordPickerSorting: "\\\\title" },
        concert: { recordPickerDisplay: "$venue" },
      }),
    );
    expect(tables.track).toMatchObject({
      visible: false,
      order: -1,
      recordPickerSorting: "\\\\title",
      recordPickerDisplay: builtInPickerSetting("track", "recordPickerDisplay"),
    });
    expect(tables.concert).toMatchObject({
      order: null,
      recordPickerSorting: null,
      recordPickerDisplay: "$venue",
    });
    // Blank is the user's too.
    const blank = effectiveTableSettings(
      tableRows({ album: { recordPickerDisplay: "" } }),
    );
    expect(blank.album?.recordPickerDisplay).toBe("");
  });

  it("leave the prelude settings the user's, for the prelude to fall back on", () => {
    const tables = effectiveTableSettings(
      tableRows({ album: { defaultTextSearch: "title:@x" } }),
    );
    expect(tables.album?.defaultTextSearch).toBe("title:@x");
    expect(tables.album?.linkedRecordComparison).toBeNull();
    expect(tables.track?.defaultTextSearch).toBeNull();
  });

  it("are ordered by the app until the user arranges them, then by the user alone", () => {
    const names = ["play", "concert", "album", "track", "artist"];
    const unarranged = tableRows({ album: { visible: false } });
    expect(tablesArranged(unarranged)).toBe(false);
    expect(
      orderTables(names, (n) => n, effectiveTableSettings(unarranged)),
    ).toEqual(["track", "artist", "album", "play", "concert"]);

    const arranged = tableRows({ play: { order: 1 }, concert: { order: 2 } });
    expect(tablesArranged(arranged)).toBe(true);
    const tables = effectiveTableSettings(arranged);
    expect(tables.track?.order).toBeNull();
    // The app's tables the user hasn't placed go after, by name.
    expect(orderTables(names, (n) => n, tables)).toEqual([
      "play",
      "concert",
      "album",
      "artist",
      "track",
    ]);
  });

  it("keep the same objects until the user's rows change", () => {
    const user = tableRows({ track: { visible: false } });
    const all = effectiveTableSettings(user);
    expect(effectiveTableSettings(user)).toBe(all);
    // Another table's change leaves this one's object alone.
    const next = { ...user, ...tableRows({ album: { visible: false } }) };
    expect(effectiveTableSettings(next).track).toBe(all.track);
    expect(effectiveTableSettings(next).artist).toBe(all.artist);
    expect(effectiveTableSettings(next).album).not.toBe(all.album);
    // But arranging them changes every table's.
    const arranged = { ...user, ...tableRows({ play: { order: 1 } }) };
    expect(effectiveTableSettings(arranged).track).not.toBe(all.track);
  });

  it("tell the app's record picker from the user's", () => {
    expect(pickerOrigin("track", undefined)).toBe("builtIn");
    expect(
      pickerOrigin("track", tableRows({ track: { visible: false } }).track),
    ).toBe("builtIn");
    expect(
      pickerOrigin(
        "track",
        tableRows({ track: { recordPickerDisplay: "" } }).track,
      ),
    ).toBe("customized");
    expect(pickerOrigin("play", undefined)).toBe("generated");
    expect(
      pickerOrigin(
        "play",
        tableRows({ play: { recordPickerSorting: "\\\\id" } }).play,
      ),
    ).toBe("customized");
  });
});

describe("arranging the tables", () => {
  const every = allTables.map((t) => t.name);
  const main = every.filter((name) => !name.startsWith("/"));
  const shown = (settings: TableSettingsByTable) =>
    orderTables(main, (n) => n, settings);

  it("writes the app's order with the first move, so only the moved table moves", () => {
    const app = effectiveTableSettings({});
    const before = shown(app);
    const [first, second, third] = before;
    const moves = tableMoveOrders(main, app, third, undefined, first);
    // The app's keys leave room: only the moved table needs one of its own.
    expect(moves).toHaveLength(1);
    const orders = materializeTableOrders(every, app, moves);
    // Every table the app places is written, and nothing else.
    expect(orders.map((o) => o.tableName).sort()).toEqual(
      every.filter((name) => app[name]?.order != null).sort(),
    );
    const user = tableRows(
      Object.fromEntries(
        orders.map(({ tableName, order }) => [tableName, { order }]),
      ),
    );
    expect(tablesArranged(user)).toBe(true);
    expect(shown(effectiveTableSettings(user))).toEqual([
      third,
      first,
      second,
      ...before.slice(3),
    ]);
  });

  it("writes nothing for a move that goes nowhere", () => {
    const app = effectiveTableSettings({});
    const [first, second, third] = shown(app);
    expect(
      materializeTableOrders(
        every,
        app,
        tableMoveOrders(main, app, second, first, third),
      ),
    ).toEqual([]);
  });
});

/** The queries migration 0020 seeded, as it stored them, which the built-ins
 * replaced. */
const SEEDED_CONTEXTUAL_QUERIES: Record<string, [string, string, string]> = {
  [BUILT_IN_CONTEXTUAL_QUERY_IDS.artistAlbums]: [
    "artist",
    "albums",
    String.raw`{"base":"album","filter":{"custom":"++#track{++#credit{artist.id:@id}}","presets":[]},"sort":{"custom":"\\\\year \\d"},"display":{"custom":"$title $year @{width:35 color:light}"}}`,
  ],
  [BUILT_IN_CONTEXTUAL_QUERY_IDS.artistTags]: [
    "artist",
    "tags",
    String.raw`{"base":"tag","filter":{"custom":"++#track_tag{track{++#credit{artist.id:@id}}}","presets":[]},"sort":{"custom":"\\\\#track{++#credit{artist.id:@id}} \\d\n\\\\name \\\\id"},"display":{"custom":"$name\n$#track{++#credit{artist.id:@id}} @{size:small color:light width:20 align:right}"}}`,
  ],
  [BUILT_IN_CONTEXTUAL_QUERY_IDS.albumTags]: [
    "album",
    "tags",
    String.raw`{"base":"tag","filter":{"custom":"++#track_tag{track.album.id:@id}","presets":[]},"sort":{"custom":"\\\\#track{album.id:@id} \\d\n\\\\name \\\\id"},"display":{"custom":"$name\n$#track{album.id:@id} @{size:small color:light width:20 align:right}"}}`,
  ],
};

describe("the built-in contextual queries", () => {
  // As the record editor runs one: under the prelude, then `@id`.
  const definitions = contextDefinitions(PRELUDE.text, "");

  it("are what migration 0020 seeded", () => {
    expect(BUILT_IN_CONTEXTUAL_QUERIES).toHaveLength(3);
    for (const q of BUILT_IN_CONTEXTUAL_QUERIES) {
      const [table, name, stored] = SEEDED_CONTEXTUAL_QUERIES[q.id] ?? [];
      expect([q.table, q.name], q.id).toEqual([table, name]);
      expect(q.definition, q.id).toEqual(definitionFromStored(stored ?? ""));
    }
  });

  it("each compile, section by section, on the table they list", () => {
    for (const q of BUILT_IN_CONTEXTUAL_QUERIES) {
      expect(lockedColumns.has(`main/${q.table}`), q.id).toBe(true);
      for (const section of SECTIONS) {
        const text = sectionText(q.definition, section);
        expect(text, `${q.id} ${section}`).not.toBe("");
        const problem = checkFragment(
          SCHEMA_JSON,
          definitions,
          q.definition.base,
          section,
          text,
          { kind: "custom", section },
        );
        expect(problem, `${q.id} ${section}`).toBeNull();
      }
    }
  });

  it("name only what the app locks", () => {
    for (const q of BUILT_IN_CONTEXTUAL_QUERIES) {
      for (const section of SECTIONS) {
        const deps =
          analyzer.analyze(
            definitions,
            {
              kind: KIND[section],
              baseTable: q.definition.base,
              code: sectionText(q.definition, section),
            },
            { dependencies: true },
          ).dependencies ?? [];
        expect(deps.length, `${q.id} ${section}`).toBeGreaterThan(0);
        expect(unlockedDependencies(deps), `${q.id} ${section}`).toEqual([]);
      }
    }
  });

  it("have unique ids, each one of the fixed ones", () => {
    const ids = BUILT_IN_CONTEXTUAL_QUERIES.map((q) => q.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(ids)).toEqual(
      new Set(Object.values(BUILT_IN_CONTEXTUAL_QUERY_IDS)),
    );
    for (const id of ids) expect(BUILT_IN_IDS).toContain(id);
  });
});

describe("the contextual queries in force", () => {
  const ALBUMS = BUILT_IN_CONTEXTUAL_QUERY_IDS.artistAlbums;
  const TAGS = BUILT_IN_CONTEXTUAL_QUERY_IDS.albumTags;
  const app = (id: string) => builtInContextualQuery(id)!;
  const TABLES = [{ name: "artist" }, { name: "album" }, { name: "track" }];
  const written = (filter: string): QueryDefinition => ({
    ...app(ALBUMS).definition,
    filter: { custom: filter, presets: [] },
  });
  const row = (over: Partial<ContextualQueryRow>): ContextualQueryRow => ({
    id: ALBUMS,
    tableName: "artist",
    name: null,
    definition: null,
    ...over,
  });

  it("are the app's where the user has no row", () => {
    const queries = effectiveContextualQueries([], TABLES);
    expect(queries.map((q) => q.id)).toEqual(
      BUILT_IN_CONTEXTUAL_QUERIES.map((q) => q.id),
    );
    expect(queries[0]).toEqual({
      id: ALBUMS,
      tableName: "artist",
      name: "albums",
      definition: app(ALBUMS).definition,
      builtIn: true,
      customized: false,
    });
  });

  it("take the app's name and query for a null column", () => {
    const [albums] = effectiveContextualQueries([row({})], TABLES);
    expect(albums).toMatchObject({
      name: "albums",
      definition: app(ALBUMS).definition,
      customized: false,
    });
  });

  it("apply the user's override, a column at a time", () => {
    const renamed = effectiveContextualQueries(
      [row({ name: "records" })],
      TABLES,
    );
    expect(renamed[0]).toMatchObject({
      name: "records",
      definition: app(ALBUMS).definition,
      builtIn: true,
      customized: true,
    });
    const rewritten = effectiveContextualQueries(
      [row({ definition: written("year:>2000") })],
      TABLES,
    );
    expect(rewritten[0]).toMatchObject({
      name: "albums",
      definition: written("year:>2000"),
      customized: true,
    });
    // On the app's table, whatever the row says.
    const moved = effectiveContextualQueries(
      [row({ tableName: "track", name: "x" })],
      TABLES,
    );
    expect(moved[0]?.tableName).toBe("artist");
  });

  it("list the user's own after the app's", () => {
    const mine = row({
      id: "mine",
      tableName: "track",
      name: "same album",
      definition: written("x"),
    });
    const unnamed = row({ id: "unnamed", tableName: "track" });
    const queries = effectiveContextualQueries([mine, unnamed], TABLES);
    expect(queries).toHaveLength(BUILT_IN_CONTEXTUAL_QUERIES.length + 2);
    expect(queries.at(-2)).toEqual({
      ...mine,
      builtIn: false,
      customized: false,
    });
    // An unwritten query, by the default name.
    expect(queries.at(-1)).toMatchObject({
      name: "query",
      definition: definitionFromStored(""),
      builtIn: false,
    });
  });

  it("pass over one of the app's on a table the database lacks", () => {
    const queries = effectiveContextualQueries(
      [row({ name: "records" })],
      [{ name: "album" }],
    );
    expect(queries.map((q) => q.id)).toEqual([TAGS]);
  });

  it("are the same objects until what they're of changes", () => {
    const rows = [row({ name: "records" })];
    const first = effectiveContextualQueries(rows, TABLES);
    expect(effectiveContextualQueries(rows, TABLES)).toBe(first);
    // Another row's change keeps the others' objects.
    const next = [...rows, row({ id: TAGS, name: "labels" })];
    const second = effectiveContextualQueries(next, TABLES);
    expect(second).not.toBe(first);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    // A new list of tables is merged again, with the same queries.
    const third = effectiveContextualQueries(rows, [...TABLES]);
    expect(third).not.toBe(first);
    expect(third[0]).toBe(first[0]);
  });

  it("store an override that says what the app says as the app's", () => {
    const albums = app(ALBUMS);
    expect(
      normalizedOverride(
        albums,
        row({ name: "albums", definition: { ...albums.definition } }),
      ),
    ).toBeNull();
    expect(
      normalizedOverride(
        albums,
        row({ name: "records", definition: { ...albums.definition } }),
      ),
    ).toEqual(row({ name: "records" }));
    const kept = row({ name: "records" });
    expect(normalizedOverride(albums, kept)).toBe(kept);
  });
});

// The saved queries a new library is seeded with (`backend/src/new_library.rs`,
// spec §4.5) open on their tables' defaults, which are built-in presets.
describe("the new library's saved queries", () => {
  const SEED = readFileSync(
    new URL("../../../../backend/src/new_library.rs", import.meta.url),
    "utf8",
  );
  const definitions = [...SEED.matchAll(/definition: r#"(.*)"#,/g)].map(
    (m) =>
      JSON.parse(m[1]) as {
        base: string;
        filter: { presets: string[] };
        sort: { preset: string };
        display: { preset: string };
      },
  );
  const presets = withBuiltInPresets([], {});

  it("are the tracks, albums and artists", () => {
    expect(definitions.map((d) => d.base)).toEqual([
      "track",
      "album",
      "artist",
    ]);
  });

  it("each name its table's default built-in sort and display", () => {
    for (const def of definitions) {
      expect(def.filter.presets).toEqual([]);
      for (const section of ["sort", "display"] as const) {
        const id = def[section].preset;
        const preset = presets.find((p) => p.id === id);
        expect(preset, id).toMatchObject({
          baseTable: def.base,
          section,
          isDefault: true,
        });
      }
    }
    // Every `builtin:` id in the file is one of those.
    const named = [...SEED.matchAll(/builtin:[\w/-]+/g)].map((m) => m[0]);
    expect(named).toHaveLength(definitions.length * 2);
  });
});
