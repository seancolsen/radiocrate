// The world a plan simulates its steps in: the records holding Querydown, as
// plain immutable data, and the dependents read from it, each knowing how to
// write a rewrite or a remedy back into a new world.

import { isBuiltInPresetId } from "../builtIns/presets";
import type { FieldRef, Preset } from "api-client";
import type { QuerydownCode } from "querydown-js";
import {
  BUILT_IN_COMPARISONS,
  comparisonDefinition,
  comparisonDefinitionHead,
  hasCondition,
  tableComparisons,
} from "../customComparisons";
import {
  builtInExpression,
  computedDefinition,
  computedDefinitionHead,
  hasExpression,
  tableComputedColumns,
} from "../computedColumns";
import {
  contextDefinitions,
  DEFAULT_CONTEXTUAL_QUERY_NAME,
  type ContextualQueryRow,
} from "../contextualQuery";
import { builtInContextualQuery } from "../builtIns/contextualQueries";
import {
  asSection,
  definitionFromStored,
  filterStrategyOf,
  playlistOrderContent,
  type QueryDefinition,
  type Section,
  type SectionContent,
  usesPreset,
  withoutPresets,
} from "../definition";
import type { OverridesByTable } from "../fieldMetadata";
import {
  PLAYLIST_BASE,
  playlistDefinitionFromStored,
  type PlaylistDefinition,
  type Sections,
} from "../playlist";
import {
  querydownTableName,
  schemaLinks,
  type SchemaTable,
  splitTableName,
  qualifiedTableName,
} from "../schema";
import {
  composePrelude,
  effectiveSetting,
  generatedPrelude,
  isCustomized,
  PRELUDE_MEMBERS,
  PRELUDE_SETTINGS,
  settingDefinition,
  QUERYDOWN_SETTINGS,
  settingDefinitionHead,
  type GeneratedDefinition,
  type PreludeSetting,
  type TableSettings,
  type TableSettingsByTable,
} from "../tableSettings";
import type {
  DependentInfo,
  PieceName,
  PlanPage,
  Remedy,
  StructureChange,
  StructureTarget,
  StructureWorld,
} from "./types";
import type { ComputedColumnRow, CustomComparisonRow } from "api-client";

/** A saved query or playlist, its definition parsed. */
export type SourceRecord =
  | { id: string; kind: "query"; name: string; def: QueryDefinition }
  | { id: string; kind: "playlist"; name: string; def: PlaylistDefinition };

/** The world as a plan simulates it. Every write makes a new reference along
 * its path, so a record that's the same object as it was is unchanged. */
export interface WorldState {
  tables: readonly SchemaTable[];
  tableSettings: TableSettingsByTable;
  computedColumns: readonly ComputedColumnRow[];
  customComparisons: readonly CustomComparisonRow[];
  userPrelude: string;
  presets: readonly Preset[];
  sources: readonly SourceRecord[];
  pages: readonly PlanPage[];
  /** The user's rows alone. The app's built-in fields name only what it
   * locks, so no change can break one, and none is a dependent (spec
   * 2026-12-built-in-defaults §7). */
  fieldMetadata: OverridesByTable;
  /** The user's rows alone: their own queries, and their overrides of the
   * app's, whose query, when they've written one, is a dependent like any
   * other. The app's own queries aren't (§7). */
  contextualQueries: readonly ContextualQueryRow[];
}

export function worldState(world: StructureWorld): WorldState {
  return {
    tables: world.tables,
    tableSettings: world.tableSettings,
    computedColumns: world.computedColumns,
    customComparisons: world.customComparisons,
    userPrelude: world.userPrelude,
    presets: world.presets,
    sources: world.sources.map((s): SourceRecord =>
      s.kind === "playlist"
        ? {
            id: s.id,
            kind: "playlist",
            name: s.name,
            def: playlistDefinitionFromStored(s.definition),
          }
        : {
            id: s.id,
            kind: "query",
            name: s.name,
            def: definitionFromStored(s.definition),
          },
    ),
    pages: world.pages,
    fieldMetadata: world.fieldMetadata,
    contextualQueries: world.contextualQueries,
  };
}

// ── Pieces and dependents ───────────────────────────────────────────────────

/** One piece of Querydown to modify. A definition's code is its whole
 * definition, `head` then the expression; what comes back is cut down to the
 * expression again by the head it should have after the change. */
export interface Piece {
  name: PieceName;
  code: QuerydownCode;
  /** The expression alone, for a definition: what a line shows. */
  shown: string;
  definition?: { head: string; headAfter: (change: StructureChange) => string };
}

/** A record holding Querydown, read from a world. */
export interface Dependent {
  info: DependentInfo;
  /** The prelude its pieces are checked under. */
  prelude: string;
  /** The same prelude in parts, to leave out what a piece can't use
   * ({@link prunedPrelude}). */
  parts: PreludeParts;
  pieces: Piece[];
  /** The table its sections are of, as the app names it, when it goes with
   * the record: a builder query's, a preset's, a contextual query's, a
   * field's. */
  base?: string;
  /** Whether a table rename rewrites {@link base} (a builder query's). */
  baseIsStored: boolean;
  remedy: Remedy;
  /** The world with these pieces' new texts. A definition's text is its new
   * expression; `base`'s, the new table name. */
  write(world: WorldState, texts: ReadonlyMap<PieceName, string>): WorldState;
  /** The world after the remedy, for the pieces that broke: without the
   * record, or with those pieces back to their defaults. */
  remedied(world: WorldState, broken: readonly PieceName[]): WorldState;
  /** The target the record is, for a `remove` remedy. */
  asTarget?: StructureTarget;
}

export const sameTable = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/** A renamed table's new name, as the app names it. */
export function renamedTable(table: string, newName: string): string {
  return qualifiedTableName(splitTableName(table).schema, newName);
}

/** The table a definition's head names after `change`. */
function tableAfter(table: string, change: StructureChange): string {
  return change.kind === "rename" &&
    change.target.kind === "table" &&
    sameTable(change.target.table, table)
    ? renamedTable(table, change.newName)
    : table;
}

// ── The prelude, in parts ───────────────────────────────────────────────────

/** One definition the app generates into the prelude. `key` is the id of
 * the dependent it is (`computed:…`, `setting:…`, `comparison:…`), `name` its
 * name as {@link looseName} has it, and `implicit` whether code uses it
 * without naming it (a table's text search and linked record comparison). */
export interface PreludeDefinition {
  key: string;
  name: string;
  text: string;
  implicit: boolean;
}

/** A prelude as its generated definitions, in order, and what follows them:
 * the user's prelude (and a contextual query's `@id`). */
export interface PreludeParts {
  defs: readonly PreludeDefinition[];
  tail: string;
}

/** A name as the compiler matches it, near enough: case, spaces, backticks
 * and underscores aside. */
export const looseName = (name: string): string =>
  name.toLowerCase().replace(/[\s_`-]/g, "");

/** Every definition `generatedPrelude` makes of `world`, in its order. */
export function preludeDefinitions(world: WorldState): PreludeDefinition[] {
  const defs: PreludeDefinition[] = [];
  for (const { name: table } of world.tables) {
    for (const column of tableComputedColumns(table, world.computedColumns)) {
      if (!hasExpression(column.expression)) continue;
      defs.push({
        key: computedId(table, column.name),
        name: looseName(column.name),
        text: computedDefinition(table, column.name, column.expression).text,
        implicit: false,
      });
    }
  }
  for (const { name: table } of world.tables) {
    for (const setting of PRELUDE_SETTINGS) {
      const expression = effectiveSetting(
        world.tableSettings[table],
        table,
        setting,
      );
      if (expression === null) continue;
      defs.push({
        key: settingId(table, setting),
        name: looseName(PRELUDE_MEMBERS[setting]),
        text: settingDefinition(table, setting, expression).text,
        implicit: true,
      });
    }
  }
  for (const { name: table } of world.tables) {
    for (const c of tableComparisons(table, world.customComparisons)) {
      if (!hasCondition(c.expression)) continue;
      defs.push({
        key: comparisonId(table, c.name),
        name: looseName(c.name),
        text: comparisonDefinition(table, c.name, c.expression).text,
        implicit: false,
      });
    }
  }
  return defs;
}

/** The names a change concerns, loosely: what a rename's new name might
 * clash with, and what the target is called now. */
function changeNames(change: StructureChange | undefined): string[] {
  if (change?.kind !== "rename") return [];
  const target = change.target;
  const own =
    target.kind === "column"
      ? target.column
      : target.kind === "table"
        ? splitTableName(target.table).table
        : target.name;
  return [looseName(change.newName), looseName(own)];
}

/** The prelude a piece of `code` is checked under, without the generated
 * definitions it can't use: those it doesn't mention (loosely), by itself or
 * through the definitions it does, nor uses implicitly. Under a rename, also
 * those of the names it concerns, which the new name may clash with. Much
 * quicker to check code under than the whole prelude, which the compiler
 * reads afresh for every piece; and the same to the piece, as it never uses
 * what's left out. */
export function prunedPrelude(
  parts: PreludeParts,
  code: string,
  change?: StructureChange,
): string {
  const named = new Set(changeNames(change));
  addNames(named, code);
  addNames(named, parts.tail);
  const kept = parts.defs.map(() => false);
  for (let grew = true; grew;) {
    grew = false;
    parts.defs.forEach((def, i) => {
      if (kept[i] || !(def.implicit || named.has(def.name))) return;
      kept[i] = true;
      addNames(named, def.text);
      grew = true;
    });
  }
  const texts = parts.defs.filter((_, i) => kept[i]).map((def) => def.text);
  return [...texts, parts.tail].filter((text) => text !== "").join("\n");
}

/** Every name `text` might use something by, loosely (see {@link addNames}). */
export function wordsOf(text: string): Set<string> {
  const words = new Set<string>();
  addNames(words, text);
  return words;
}

/** Adds every name `text` might use a definition by, loosely: each word, and
 * what each pair of backticks holds. More than it uses, which only keeps more
 * of the prelude. */
function addNames(names: Set<string>, text: string): void {
  for (const match of text.matchAll(/`([^`]*)`|[\p{L}\p{N}_]+/gu)) {
    names.add(looseName(match[1] ?? match[0]));
  }
}

/** The prelude in force, but for one generated definition. */
export function preludeWithout(
  world: WorldState,
  except?: GeneratedDefinition,
): string {
  return composePrelude(
    generatedPrelude(
      world.tables,
      world.tableSettings,
      world.computedColumns,
      world.customComparisons,
      except,
    ),
    world.userPrelude,
  ).text;
}

function section(
  name: PieceName,
  kind: "conditions" | "sorting" | "display",
  table: string,
  code: string,
): Piece[] {
  if (code.trim() === "") return [];
  return [
    {
      name,
      code: { kind, baseTable: querydownTableName(table), code },
      shown: code,
    },
  ];
}

/** The Querydown pieces of a query's or a playlist's three sections on
 * `base`: the filter's own text (unless it's basic text), and a sort and
 * display written out. Presets are dependents of their own. */
function sectionPieces(def: Sections, base: string): Piece[] {
  return [
    ...(filterStrategyOf(def.filter) === "querydown"
      ? section("filter", "conditions", base, def.filter.custom)
      : []),
    ...("custom" in def.sort
      ? section("sort", "sorting", base, def.sort.custom)
      : []),
    ...("custom" in def.display
      ? section("display", "display", base, def.display.custom)
      : []),
  ];
}

function queryPieces(def: QueryDefinition): Piece[] {
  if (def.full != null) {
    return def.full.trim() === ""
      ? []
      : [
          {
            name: "full",
            code: { kind: "query", code: def.full },
            shown: def.full,
          },
        ];
  }
  if (def.base.trim() === "") return [];
  return sectionPieces(def, def.base.trim());
}

/** `def` with new texts for its sections, and its base. */
function writeSections<D extends Sections>(
  def: D,
  texts: ReadonlyMap<PieceName, string>,
): D {
  let next = def;
  const filter = texts.get("filter");
  if (filter !== undefined) {
    next = { ...next, filter: { ...next.filter, custom: filter } };
  }
  const sort = texts.get("sort");
  if (sort !== undefined) next = { ...next, sort: { custom: sort } };
  const display = texts.get("display");
  if (display !== undefined) next = { ...next, display: { custom: display } };
  return next;
}

function writeQuery(
  def: QueryDefinition,
  texts: ReadonlyMap<PieceName, string>,
): QueryDefinition {
  let next = writeSections(def, texts);
  const full = texts.get("full");
  if (full !== undefined) next = { ...next, full };
  const base = texts.get("base");
  if (base !== undefined) next = { ...next, base };
  return next;
}

/** A playlist with its broken sections cleared: the filter's text emptied,
 * the sort back to "Playlist order", the display empty. */
function clearPlaylist(
  def: PlaylistDefinition,
  broken: readonly PieceName[],
): PlaylistDefinition {
  let next = def;
  if (broken.includes("filter")) {
    next = { ...next, filter: { ...next.filter, custom: "" } };
  }
  if (broken.includes("sort")) next = { ...next, sort: playlistOrderContent() };
  if (broken.includes("display")) next = { ...next, display: { custom: "" } };
  return next;
}

function replaceSource(
  world: WorldState,
  id: string,
  update: (source: SourceRecord) => SourceRecord | null,
): WorldState {
  return {
    ...world,
    sources: world.sources.flatMap((s) => {
      if (s.id !== id) return [s];
      const next = update(s);
      return next ? [next] : [];
    }),
  };
}

function replacePage(
  world: WorldState,
  tabId: string,
  update: (page: PlanPage) => PlanPage,
): WorldState {
  return {
    ...world,
    pages: world.pages.map((p) => (p.tabId === tabId ? update(p) : p)),
  };
}

function setComputed(
  world: WorldState,
  table: string,
  name: string,
  expression: string | null | undefined,
): WorldState {
  const { schema, table: tableName } = splitTableName(table);
  return {
    ...world,
    computedColumns: world.computedColumns.flatMap((row) =>
      row.schemaName === schema &&
      row.tableName === tableName &&
      row.name === name
        ? expression === undefined
          ? []
          : [{ ...row, expression }]
        : [row],
    ),
  };
}

function setComparison(
  world: WorldState,
  table: string,
  name: string,
  expression: string | null | undefined,
): WorldState {
  const { schema, table: tableName } = splitTableName(table);
  return {
    ...world,
    customComparisons: world.customComparisons.flatMap((row) =>
      row.schemaName === schema &&
      row.tableName === tableName &&
      row.name === name
        ? expression === undefined
          ? []
          : [{ ...row, expression }]
        : [row],
    ),
  };
}

function setSetting(
  world: WorldState,
  table: string,
  patch: Partial<TableSettings>,
): WorldState {
  const own = world.tableSettings[table];
  if (!own) return world;
  return {
    ...world,
    tableSettings: { ...world.tableSettings, [table]: { ...own, ...patch } },
  };
}

function setField(
  world: WorldState,
  table: string,
  key: string,
  patch: { sorting?: string | null; display?: string | null },
): WorldState {
  const own = world.fieldMetadata[table]?.[key];
  if (!own) return world;
  return {
    ...world,
    fieldMetadata: {
      ...world.fieldMetadata,
      [table]: { ...world.fieldMetadata[table], [key]: { ...own, ...patch } },
    },
  };
}

function replaceContextual(
  world: WorldState,
  id: string,
  update: (query: ContextualQueryRow) => ContextualQueryRow | null,
): WorldState {
  return {
    ...world,
    contextualQueries: world.contextualQueries.flatMap((q) => {
      if (q.id !== id) return [q];
      const next = update(q);
      return next ? [next] : [];
    }),
  };
}

/** What a field's sections list records of: a multi-record field's related
 * table, or the table a link column links to. Undefined for a field without
 * embedded records. */
function fieldTable(
  tables: readonly SchemaTable[],
  table: string,
  field: FieldRef,
): string | undefined {
  if ("multiLink" in field) return field.multiLink.relatedTableName;
  if ("columnName" in field) {
    return schemaLinks(tables).find(
      (l) => l.fromTable === table && l.fromColumn === field.columnName,
    )?.toTable;
  }
  return undefined;
}

/** The field a {@link fieldRefKey} stands for. */
export function fieldRefFromKey(key: string): FieldRef | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    return undefined;
  }
  if (Array.isArray(parsed)) {
    const [a, b] = parsed as unknown[];
    if (typeof a !== "string") return undefined;
    if (parsed.length === 1) return { columnName: a };
    if (parsed.length === 2 && typeof b === "string") {
      return { multiLink: { relatedTableName: a, fkColumnName: b } };
    }
    return undefined;
  }
  if (parsed !== null && typeof parsed === "object") {
    const object = parsed as Record<string, unknown>;
    if (typeof object.contextualQuery === "string") {
      return { contextualQuery: object.contextualQuery };
    }
    if (typeof object.computedColumn === "string") {
      return { computedColumn: object.computedColumn };
    }
  }
  return undefined;
}

const hasTable = (world: WorldState, table: string) =>
  world.tables.some((t) => t.name === table);

function definitionPiece(
  head: string,
  expression: string,
  headAfter: (change: StructureChange) => string,
): Piece {
  return {
    name: "definition",
    code: { kind: "definitions", code: head + expression },
    shown: expression,
    definition: { head, headAfter },
  };
}

/** Every dependent in `world`, in a stable order: saved queries and
 * playlists, open pages, presets, contextual queries, computed columns,
 * comparisons, table settings, fields, and the user's prelude. */
export function dependentsOf(world: WorldState): Dependent[] {
  const deps: Omit<Dependent, "parts">[] = [];
  const full = preludeWithout(world);

  for (const source of world.sources) {
    if (source.kind === "query") {
      const def = source.def;
      const builder = def.full == null;
      deps.push({
        info: {
          id: `query:${source.id}`,
          kind: "query",
          sourceId: source.id,
          name: source.name,
        },
        prelude: full,
        pieces: queryPieces(def),
        base: builder && def.base.trim() !== "" ? def.base.trim() : undefined,
        baseIsStored: builder,
        remedy: "delete",
        write: (w, texts) =>
          replaceSource(w, source.id, (s) =>
            s.kind === "query" ? { ...s, def: writeQuery(s.def, texts) } : s,
          ),
        remedied: (w) => replaceSource(w, source.id, () => null),
      });
    } else {
      deps.push({
        info: {
          id: `playlist:${source.id}`,
          kind: "playlist",
          sourceId: source.id,
          name: source.name,
        },
        prelude: full,
        pieces: sectionPieces(source.def, PLAYLIST_BASE),
        baseIsStored: false,
        remedy: "clearSection",
        write: (w, texts) =>
          replaceSource(w, source.id, (s) =>
            s.kind === "playlist"
              ? { ...s, def: writeSections(s.def, texts) }
              : s,
          ),
        remedied: (w, broken) =>
          replaceSource(w, source.id, (s) =>
            s.kind === "playlist"
              ? { ...s, def: clearPlaylist(s.def, broken) }
              : s,
          ),
      });
    }
  }

  for (const page of world.pages) {
    const info: DependentInfo = {
      id: `page:${page.tabId}`,
      kind: "page",
      tabId: page.tabId,
      pageKind: page.kind,
      name: page.name,
    };
    if (page.kind === "query") {
      const def = page.live;
      const builder = def.full == null;
      deps.push({
        info,
        prelude: full,
        pieces: queryPieces(def),
        base: builder && def.base.trim() !== "" ? def.base.trim() : undefined,
        baseIsStored: builder,
        remedy: null,
        write: (w, texts) =>
          replacePage(w, page.tabId, (p) =>
            p.kind === "query" ? { ...p, live: writeQuery(p.live, texts) } : p,
          ),
        remedied: (w) => w,
      });
    } else {
      deps.push({
        info,
        prelude: full,
        pieces: sectionPieces(page.live, PLAYLIST_BASE),
        baseIsStored: false,
        remedy: null,
        write: (w, texts) =>
          replacePage(w, page.tabId, (p) =>
            p.kind === "playlist"
              ? { ...p, live: writeSections(p.live, texts) }
              : p,
          ),
        remedied: (w) => w,
      });
    }
  }

  for (const preset of world.presets) {
    // A built-in names only what no structure change can touch (§2.5 of
    // specs/2026-12-built-in-defaults), and it isn't the user's to rewrite.
    if (isBuiltInPresetId(preset.id)) continue;
    const sectionName = asSection(preset.section);
    const kind =
      sectionName === "filter"
        ? "conditions"
        : sectionName === "sort"
          ? "sorting"
          : "display";
    const basicText =
      sectionName === "filter" && preset.filterStrategy === "basic_text";
    deps.push({
      info: {
        id: `preset:${preset.id}`,
        kind: "preset",
        presetId: preset.id,
        name: preset.name,
        table: preset.baseTable,
        section: sectionName,
      },
      prelude: full,
      pieces: basicText
        ? []
        : section(sectionName, kind, preset.baseTable, preset.definition),
      base: preset.baseTable,
      baseIsStored: false,
      remedy: "delete",
      write: (w, texts) => {
        const text = texts.get(sectionName);
        if (text === undefined) return w;
        return {
          ...w,
          presets: w.presets.map((p) =>
            p.id === preset.id ? { ...p, definition: text } : p,
          ),
        };
      },
      remedied: (w) => withoutPreset(w, preset.id),
    });
  }

  const contextPrelude = contextDefinitions(full, "");
  for (const query of world.contextualQueries) {
    // An unwritten query, or the app's query of one of its own: nothing of
    // the user's to break.
    const def = query.definition;
    if (def === null) continue;
    const base = def.base.trim();
    const info = contextualInfo(query);
    deps.push({
      info,
      prelude: contextPrelude,
      pieces: base === "" ? [] : sectionPieces(def, base),
      base: base === "" ? undefined : base,
      baseIsStored: true,
      // One of the app's goes back to the app's query, which no change can
      // break; one of the user's own goes.
      remedy: info.builtIn ? "reset" : "delete",
      write: (w, texts) =>
        replaceContextual(w, query.id, (q) =>
          q.definition === null
            ? q
            : { ...q, definition: writeQuery(q.definition, texts) },
        ),
      remedied: (w) =>
        replaceContextual(w, query.id, (q) =>
          info.builtIn ? { ...q, definition: null } : null,
        ),
    });
  }

  for (const row of world.computedColumns) {
    const table = qualifiedTableName(row.schemaName, row.tableName);
    if (!hasTable(world, table) || !hasExpression(row.expression)) continue;
    const builtIn = builtInExpression(table, row.name) !== null;
    const name = row.name;
    deps.push({
      info: {
        id: computedId(table, name),
        kind: "computed",
        table,
        name,
        builtIn,
      },
      prelude: preludeWithout(world, { table, computedColumn: name }),
      pieces: [
        definitionPiece(
          computedDefinitionHead(table, name),
          row.expression,
          (change) => computedDefinitionHead(tableAfter(table, change), name),
        ),
      ],
      baseIsStored: false,
      remedy: builtIn ? "reset" : "remove",
      asTarget: builtIn ? undefined : { kind: "computedColumn", table, name },
      write: (w, texts) => {
        const text = texts.get("definition");
        return text === undefined ? w : setComputed(w, table, name, text);
      },
      remedied: (w) => setComputed(w, table, name, builtIn ? null : undefined),
    });
  }

  for (const row of world.customComparisons) {
    const table = qualifiedTableName(row.schemaName, row.tableName);
    if (!hasTable(world, table) || !hasCondition(row.expression)) continue;
    const name = row.name;
    const builtIn = (
      Object.hasOwn(BUILT_IN_COMPARISONS, table)
        ? BUILT_IN_COMPARISONS[table]
        : []
    ).some((c) => c.name === name);
    deps.push({
      info: {
        id: comparisonId(table, name),
        kind: "comparison",
        table,
        name,
        builtIn,
      },
      prelude: preludeWithout(world, { table, comparison: name }),
      pieces: [
        definitionPiece(
          comparisonDefinitionHead(table, name),
          row.expression,
          (change) => comparisonDefinitionHead(tableAfter(table, change), name),
        ),
      ],
      baseIsStored: false,
      remedy: builtIn ? "reset" : "remove",
      asTarget: builtIn ? undefined : { kind: "customComparison", table, name },
      write: (w, texts) => {
        const text = texts.get("definition");
        return text === undefined ? w : setComparison(w, table, name, text);
      },
      remedied: (w) =>
        setComparison(w, table, name, builtIn ? null : undefined),
    });
  }

  for (const [table, settings] of Object.entries(world.tableSettings)) {
    if (!hasTable(world, table)) continue;
    for (const setting of QUERYDOWN_SETTINGS) {
      const text = settings[setting];
      const info: DependentInfo = {
        id: settingId(table, setting),
        kind: "setting",
        table,
        setting,
      };
      const reset = (w: WorldState) =>
        setSetting(w, table, { [setting]: null });
      if ((PRELUDE_SETTINGS as readonly string[]).includes(setting)) {
        if (!isCustomized(text)) continue;
        const prelude = setting as PreludeSetting;
        deps.push({
          info,
          prelude: preludeWithout(world, { table, setting: prelude }),
          pieces: [
            definitionPiece(
              settingDefinitionHead(table, prelude),
              text,
              (change) =>
                settingDefinitionHead(tableAfter(table, change), prelude),
            ),
          ],
          baseIsStored: false,
          remedy: "reset",
          write: (w, texts) => {
            const next = texts.get("definition");
            return next === undefined
              ? w
              : setSetting(w, table, { [setting]: next });
          },
          remedied: reset,
        });
      } else {
        if (text == null) continue;
        const piece = setting === "recordPickerSorting" ? "sort" : "display";
        deps.push({
          info,
          prelude: full,
          pieces: section(
            piece,
            piece === "sort" ? "sorting" : "display",
            table,
            text,
          ),
          baseIsStored: false,
          remedy: "reset",
          write: (w, texts) => {
            const next = texts.get(piece);
            return next === undefined
              ? w
              : setSetting(w, table, { [setting]: next });
          },
          remedied: reset,
        });
      }
    }
  }

  for (const [table, fields] of Object.entries(world.fieldMetadata)) {
    if (!hasTable(world, table)) continue;
    for (const [key, metadata] of Object.entries(fields)) {
      if (metadata.sorting == null && metadata.display == null) continue;
      const field = fieldRefFromKey(key);
      if (!field) continue;
      const listed = fieldTable(world.tables, table, field);
      if (listed === undefined) continue;
      deps.push({
        info: { id: fieldId(table, key), kind: "field", table, field },
        prelude: full,
        pieces: [
          ...section("sort", "sorting", listed, metadata.sorting ?? ""),
          ...section("display", "display", listed, metadata.display ?? ""),
        ],
        base: listed,
        baseIsStored: false,
        remedy: "reset",
        write: (w, texts) =>
          setField(w, table, key, {
            ...(texts.has("sort") ? { sorting: texts.get("sort") } : {}),
            ...(texts.has("display") ? { display: texts.get("display") } : {}),
          }),
        remedied: (w, broken) =>
          setField(w, table, key, {
            ...(broken.includes("sort") || broken.includes("base")
              ? { sorting: null }
              : {}),
            ...(broken.includes("display") || broken.includes("base")
              ? { display: null }
              : {}),
          }),
      });
    }
  }

  const generated = generatedPrelude(
    world.tables,
    world.tableSettings,
    world.computedColumns,
    world.customComparisons,
  ).text;
  deps.push({
    info: { id: "prelude", kind: "prelude" },
    prelude: generated,
    pieces:
      world.userPrelude.trim() === ""
        ? []
        : [
            {
              name: "definition",
              code: { kind: "definitions", code: world.userPrelude },
              shown: world.userPrelude,
            },
          ],
    baseIsStored: false,
    remedy: null,
    write: (w, texts) => {
      const text = texts.get("definition");
      return text === undefined ? w : { ...w, userPrelude: text };
    },
    remedied: (w) => w,
  });

  const defs = preludeDefinitions(world);
  const contextTail = contextDefinitions(world.userPrelude, "");
  return deps.map((dep) => ({
    ...dep,
    parts: {
      // A generated definition is checked without itself.
      defs: defs.filter((d) => d.key !== dep.info.id),
      tail:
        dep.info.kind === "prelude"
          ? ""
          : dep.info.kind === "contextual"
            ? contextTail
            : world.userPrelude,
    },
  }));
}

/** A contextual query's row, as a dependent: named as it's shown. */
function contextualInfo(
  row: ContextualQueryRow,
): Extract<DependentInfo, { kind: "contextual" }> {
  const app = builtInContextualQuery(row.id);
  return {
    id: `contextual:${row.id}`,
    kind: "contextual",
    contextualId: row.id,
    table: app?.table ?? row.tableName,
    name: row.name ?? app?.name ?? DEFAULT_CONTEXTUAL_QUERY_NAME,
    builtIn: app !== undefined,
  };
}

export const computedId = (table: string, name: string) =>
  `computed:${table}/${name}`;
export const comparisonId = (table: string, name: string) =>
  `comparison:${table}/${name}`;
export const settingId = (table: string, setting: string) =>
  `setting:${table}/${setting}`;
export const fieldId = (table: string, key: string) => `field:${table}/${key}`;

/** The id of the record `target` is, if it's one (a computed column or a
 * comparison): it's left out of the dependents of its own change. */
export function targetId(target: StructureTarget): string | undefined {
  if (target.kind === "computedColumn") {
    return computedId(target.table, target.name);
  }
  if (target.kind === "customComparison") {
    return comparisonId(target.table, target.name);
  }
  return undefined;
}

// ── Presets ─────────────────────────────────────────────────────────────────

/** A sort or display's fallback where a preset it held is gone. */
const QUERY_FALLBACK: Pick<QueryDefinition, "sort" | "display"> = {
  sort: { custom: "" },
  display: { custom: "" },
};
const PLAYLIST_FALLBACK: { sort: SectionContent; display: SectionContent } = {
  sort: playlistOrderContent(),
  display: { custom: "" },
};

/** The sections of `def` that hold preset `id`. */
function presetSections(def: Sections, id: string): Section[] {
  const sections: Section[] = [];
  if (def.filter.presets.includes(id)) sections.push("filter");
  if ("preset" in def.sort && def.sort.preset === id) sections.push("sort");
  if ("preset" in def.display && def.display.preset === id) {
    sections.push("display");
  }
  return sections;
}

/** The records holding preset `id`, and which of their sections do. */
export function presetUsers(
  world: WorldState,
  id: string,
): { info: DependentInfo; sections: Section[] }[] {
  const users: { info: DependentInfo; sections: Section[] }[] = [];
  const add = (
    info: DependentInfo,
    def: Sections & { full?: string | null },
  ) => {
    if (!usesPreset({ full: null, ...def }, id)) return;
    users.push({ info, sections: presetSections(def, id) });
  };
  for (const s of world.sources) {
    add(
      s.kind === "query"
        ? { id: `query:${s.id}`, kind: "query", sourceId: s.id, name: s.name }
        : {
            id: `playlist:${s.id}`,
            kind: "playlist",
            sourceId: s.id,
            name: s.name,
          },
      s.def,
    );
  }
  for (const p of world.pages) {
    add(
      {
        id: `page:${p.tabId}`,
        kind: "page",
        tabId: p.tabId,
        pageKind: p.kind,
        name: p.name,
      },
      p.live,
    );
  }
  for (const q of world.contextualQueries) {
    if (q.definition !== null) add(contextualInfo(q), q.definition);
  }
  return users;
}

/** The world without preset `id`, and without every reference to it. A
 * record that held none is the same object as it was. */
export function withoutPreset(world: WorldState, id: string): WorldState {
  const gone = (presetId: string) => presetId === id;
  return {
    ...world,
    presets: world.presets.filter((p) => p.id !== id),
    sources: world.sources.map((s): SourceRecord => {
      if (s.kind === "query") {
        const def = withoutPresets(s.def, gone, QUERY_FALLBACK);
        return def === s.def ? s : { ...s, def };
      }
      const def = withoutPresets(s.def, gone, PLAYLIST_FALLBACK);
      return def === s.def ? s : { ...s, def };
    }),
    pages: world.pages.map((p): PlanPage => {
      if (p.kind === "query") {
        const live = withoutPresets(p.live, gone, QUERY_FALLBACK);
        return live === p.live ? p : { ...p, live };
      }
      const live = withoutPresets(p.live, gone, PLAYLIST_FALLBACK);
      return live === p.live ? p : { ...p, live };
    }),
    contextualQueries: world.contextualQueries.map((q) => {
      if (q.definition === null) return q;
      const definition = withoutPresets(q.definition, gone, QUERY_FALLBACK);
      return definition === q.definition ? q : { ...q, definition };
    }),
  };
}

// ── What goes with a dropped table or column ────────────────────────────────

/** The records the server drops along with the table or column `change`
 * removes: none for any other change. */
export function goesWith(
  world: WorldState,
  change: StructureChange,
): DependentInfo[] {
  if (change.kind !== "remove") return [];
  const target = change.target;
  if (target.kind === "table") return tableRecords(world, target.table);
  if (target.kind === "column") {
    return columnFields(world, target.table, target.column);
  }
  return [];
}

function tableRecords(world: WorldState, table: string): DependentInfo[] {
  const out: DependentInfo[] = [];
  const { schema, table: tableName } = splitTableName(table);
  const onTable = (row: { schemaName: string; tableName: string }) =>
    row.schemaName === schema && row.tableName === tableName;
  for (const row of world.computedColumns) {
    if (!onTable(row)) continue;
    const builtIn = builtInExpression(table, row.name) !== null;
    if (builtIn && !hasExpression(row.expression)) continue;
    out.push({
      id: computedId(table, row.name),
      kind: "computed",
      table,
      name: row.name,
      builtIn,
    });
  }
  for (const row of world.customComparisons) {
    if (!onTable(row)) continue;
    const builtIn = (
      Object.hasOwn(BUILT_IN_COMPARISONS, table)
        ? BUILT_IN_COMPARISONS[table]
        : []
    ).some((c) => c.name === row.name);
    if (builtIn && !hasCondition(row.expression)) continue;
    out.push({
      id: comparisonId(table, row.name),
      kind: "comparison",
      table,
      name: row.name,
      builtIn,
    });
  }
  const settings = world.tableSettings[table];
  if (settings) {
    for (const setting of QUERYDOWN_SETTINGS) {
      const text = settings[setting];
      const held = (PRELUDE_SETTINGS as readonly string[]).includes(setting)
        ? isCustomized(text)
        : text != null;
      if (held) {
        out.push({
          id: settingId(table, setting),
          kind: "setting",
          table,
          setting,
        });
      }
    }
  }
  for (const [owner, fields] of Object.entries(world.fieldMetadata)) {
    for (const [key, metadata] of Object.entries(fields)) {
      if (metadata.sorting == null && metadata.display == null) continue;
      const field = fieldRefFromKey(key);
      if (!field) continue;
      const related =
        "multiLink" in field &&
        sameTable(field.multiLink.relatedTableName, table);
      if (owner === table || related) {
        out.push({
          id: fieldId(owner, key),
          kind: "field",
          table: owner,
          field,
        });
      }
    }
  }
  if (schema === "main") {
    for (const q of world.contextualQueries) {
      // An override of one of the app's queries is on one of the app's
      // tables, which can't be dropped.
      if (q.tableName !== tableName || builtInContextualQuery(q.id)) continue;
      out.push(contextualInfo(q));
    }
  }
  return out;
}

function columnFields(
  world: WorldState,
  table: string,
  column: string,
): DependentInfo[] {
  const out: DependentInfo[] = [];
  for (const [owner, fields] of Object.entries(world.fieldMetadata)) {
    for (const [key, metadata] of Object.entries(fields)) {
      if (metadata.sorting == null && metadata.display == null) continue;
      const field = fieldRefFromKey(key);
      if (!field) continue;
      const own =
        owner === table && "columnName" in field && field.columnName === column;
      const listing =
        "multiLink" in field &&
        sameTable(field.multiLink.relatedTableName, table) &&
        field.multiLink.fkColumnName === column;
      if (own || listing) {
        out.push({
          id: fieldId(owner, key),
          kind: "field",
          table: owner,
          field,
        });
      }
    }
  }
  return out;
}
