// How the Data structure page lists presets: by table, then by section, then
// by name. Pure, like the rest of `query/`.

import type { Preset } from "api-client";
import { isBuiltInPresetId, isListedPreset } from "./builtIns/presets";
import { asSection, SECTIONS, type Section } from "./definition";

/** One section's presets on one table, in name order. */
export interface PresetSectionGroup {
  section: Section;
  presets: Preset[];
}

/** One table's presets: all three sections, each in {@link SECTIONS} order,
 * whether or not it holds any. */
export interface PresetTableGroup {
  table: string;
  /** How many presets the table has, over all its sections. */
  count: number;
  sections: PresetSectionGroup[];
}

/** How preset names sort wherever presets are listed: alphabetically,
 * ignoring case and accents. */
export const byName = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { sensitivity: "base" });

/** The tables the Data structure page lists, in name order: every one of
 * `tables` (the schema's), and any other one of the user's presets is for. */
export function presetTables(
  presets: readonly Preset[],
  tables: readonly string[],
): string[] {
  const names = new Set(tables);
  // A built-in for a table the database lacks is passed over.
  for (const preset of presets) {
    if (!isBuiltInPresetId(preset.id)) names.add(preset.baseTable);
  }
  return [...names].sort(byName);
}

/** `presets` grouped by table, then section, then name (the app's built-ins
 * before the user's, and a retired built-in not at all) — one group for each of
 * {@link presetTables}, so a table with no presets is listed too. A preset in
 * `listedNames` sorts by that name rather than its own. */
export function groupPresets(
  presets: readonly Preset[],
  tables: readonly string[],
  listedNames: Readonly<Record<string, string>> = {},
): PresetTableGroup[] {
  const listedName = (p: Preset) => listedNames[p.id] ?? p.name;
  // The app's built-ins first, in the order the code lists them, then the
  // user's by name.
  const order = (a: Preset, b: Preset) => {
    const builtIn =
      Number(isBuiltInPresetId(b.id)) - Number(isBuiltInPresetId(a.id));
    if (builtIn !== 0) return builtIn;
    return isBuiltInPresetId(a.id) ? 0 : byName(listedName(a), listedName(b));
  };
  const byTable = new Map<string, Preset[]>();
  for (const preset of presets) {
    if (!isListedPreset(preset.id)) continue;
    const list = byTable.get(preset.baseTable);
    if (list) list.push(preset);
    else byTable.set(preset.baseTable, [preset]);
  }
  return presetTables(presets, tables).map((table) => {
    const list = byTable.get(table) ?? [];
    return {
      table,
      count: list.length,
      sections: SECTIONS.map((section) => ({
        section,
        presets: list
          .filter((p) => asSection(p.section) === section)
          .sort(order),
      })),
    };
  });
}
