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
import { generatedPrelude } from "../tableSettings";
import {
  BUILT_IN_PRESETS,
  builtInDefaults,
  isBuiltInPresetId,
  isListedPreset,
  withBuiltInPresets,
} from "./presets";
import {
  BUILT_IN_CONTEXTUAL_QUERY_IDS,
  BUILT_IN_FIELDS,
  builtInField,
  effectiveFieldMetadata,
  effectiveTableMetadata,
  embedOrigin,
} from "./fields";
import { BUILT_IN_IDS } from "./index";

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
