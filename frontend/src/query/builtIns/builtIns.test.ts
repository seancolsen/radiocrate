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
import { LOCKED_TABLES, type Preset } from "api-client";
import { checkFragment } from "../compile";
import { BUILT_IN_COMPUTED_COLUMNS } from "../computedColumns";
import { BUILT_IN_COMPARISONS } from "../customComparisons";
import { presetQuerydown } from "../definition";
import { readSchemaTables } from "../schema";
import { generatedPrelude } from "../tableSettings";
import {
  BUILT_IN_PRESETS,
  builtInDefaults,
  isBuiltInPresetId,
  isListedPreset,
  withBuiltInPresets,
} from "./presets";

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
