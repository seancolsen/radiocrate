// The analyzer's answers a plan is worked out from, kept: each modification of
// each piece, and each piece's dependencies. A modification under the whole
// prelude costs tens of milliseconds, and most pieces don't name what's
// changing, so a plan asks the (cheaper) dependencies first, and modifies only
// the pieces that depend on the change's target (`mayConcern`). Dependencies
// don't depend on the change, so they can be worked out ahead of it, a few at a
// time, without holding the thread (`warmPlanCache`).

import { is_querydown_error } from "querydown-js";
import type {
  QuerydownCode,
  QuerydownDependency,
  QuerydownModification,
  QuerydownTarget,
} from "querydown-js";
import { CURRENT_SCHEMA, type SchemaTable, splitTableName } from "../schema";
import type {
  Codemodder,
  StructureChange,
  StructureTarget,
  StructureWorld,
} from "./types";
import {
  type Dependent,
  dependentsOf,
  looseName,
  preludeDefinitions,
  type Piece,
  preludeWithout,
  prunedPrelude,
  sameTable,
  wordsOf,
  type WorldState,
  worldState,
} from "./world";

/** What one modification of one piece of code came to. */
export type ModResult =
  | { kind: "unchanged" }
  | { kind: "modified"; code: string }
  /** The modification can't be made: Querydown's reason. */
  | { kind: "refused"; reason: string }
  /** The code (or its prelude) doesn't compile now. */
  | { kind: "failing"; reason: string; inPrelude: boolean };

/** What one piece of code depends on, or why it can't be told. */
export type DepsResult =
  | { kind: "deps"; deps: readonly QuerydownDependency[] }
  | { kind: "failing"; reason: string; inPrelude: boolean };

/** The analyzer's answers already had, so that planning again (on every tick
 * of a checkbox) doesn't ask again. Keep one for as long as the schema stays
 * the same; one handed a world of another schema starts over. */
export interface PlanCache {
  schemaJson: string | null;
  results: Map<string, ModResult>;
  deps: Map<string, DepsResult>;
}

export function createPlanCache(): PlanCache {
  return { schemaJson: null, results: new Map(), deps: new Map() };
}

/** `cache`, emptied when it was kept for another schema. */
export function cacheFor(cache: PlanCache, schemaJson: string): PlanCache {
  if (cache.schemaJson !== schemaJson) {
    cache.schemaJson = schemaJson;
    cache.results.clear();
    cache.deps.clear();
  }
  return cache;
}

/** `err` as a failure to compile, or null for a refused modification; throws
 * anything else. */
function failure(err: unknown): { reason: string; inPrelude: boolean } | null {
  if (!is_querydown_error(err)) throw err;
  if (err.kind === "modification") return null;
  if (err.kind === "syntax" || err.kind === "compile") {
    return { reason: err.reason, inPrelude: err.section === "prelude" };
  }
  throw err;
}

export function modify(
  analyzer: Codemodder,
  cache: PlanCache,
  prelude: string,
  code: QuerydownCode,
  modification: QuerydownModification,
): ModResult {
  const key = JSON.stringify([prelude, code, modification]);
  const known = cache.results.get(key);
  if (known) return known;
  let result: ModResult;
  try {
    const outcome = analyzer.modify(prelude, code, modification);
    result = outcome.modified
      ? { kind: "modified", code: outcome.code }
      : { kind: "unchanged" };
  } catch (err) {
    const failed = failure(err);
    result = failed
      ? { kind: "failing", ...failed }
      : { kind: "refused", reason: (err as { reason: string }).reason };
  }
  cache.results.set(key, result);
  return result;
}

export function dependencies(
  analyzer: Codemodder,
  cache: PlanCache,
  prelude: string,
  code: QuerydownCode,
): DepsResult {
  const key = JSON.stringify([prelude, code]);
  const known = cache.deps.get(key);
  if (known) return known;
  let result: DepsResult;
  try {
    const analysis = analyzer.analyze(prelude, code, { dependencies: true });
    result = { kind: "deps", deps: analysis.dependencies ?? [] };
  } catch (err) {
    const failed = failure(err);
    // A modification error can't come of an analysis; were one to, the
    // piece is simply modified, as without the dependencies.
    result = failed
      ? { kind: "failing", ...failed }
      : { kind: "deps", deps: [] };
  }
  cache.deps.set(key, result);
  return result;
}

// ── Targets ─────────────────────────────────────────────────────────────────

function querydownTarget(target: StructureTarget): QuerydownTarget {
  const { schema: name, table } = splitTableName(target.table);
  const schema = name === CURRENT_SCHEMA ? [] : [name];
  switch (target.kind) {
    case "table":
      return { kind: "table", schema, table };
    case "column":
      return { kind: "column", schema, table, column: target.column };
    case "computedColumn":
      return { kind: "computed-column", schema, table, name: target.name };
    case "customComparison":
      return { kind: "custom-comparison", schema, table, name: target.name };
  }
}

export function querydownModification(
  change: StructureChange,
): QuerydownModification {
  const target = querydownTarget(change.target);
  return change.kind === "rename"
    ? { kind: "rename", target, name: change.newName }
    : { kind: "remove", target };
}

/** Whether `change`, a rename, gives its target a name that's taken, in the
 * schema or by the prelude in force: Querydown then refuses it in every
 * piece, whatever the piece names, so every piece has to be modified to say
 * so. */
export function renameRefused(
  analyzer: Codemodder,
  cache: PlanCache,
  change: StructureChange,
  world: WorldState,
  prune: boolean,
): boolean {
  if (change.kind !== "rename") return false;
  // What the new name may clash with: the schema, and the definitions of
  // the names the change concerns (`prunedPrelude`).
  const prelude = prune
    ? prunedPrelude(
        { defs: preludeDefinitions(world), tail: world.userPrelude },
        "",
        change,
      )
    : preludeWithout(world);
  const result = modify(
    analyzer,
    cache,
    prelude,
    { kind: "definitions", code: "" },
    querydownModification(change),
  );
  return result.kind === "refused";
}

// ── Whether a piece's dependencies concern a change ─────────────────────────

const depSchema = (schema: readonly string[]) =>
  schema.length === 0 ? CURRENT_SCHEMA : schema.join("/");

/** Whether a piece with dependencies `deps` may be changed by `change`: it
 * depends on the target, or on a constant or function of its own or the
 * prelude's, which a modification follows only part way. A rename also
 * concerns code that mentions the new name, which may be refused for taking
 * it. */
export function mayConcern(
  deps: readonly QuerydownDependency[],
  change: StructureChange,
  code: string,
): boolean {
  const target = change.target;
  const { schema, table } = splitTableName(target.table);
  const onTable = (dep: { schema: readonly string[]; table: string }) =>
    depSchema(dep.schema) === schema &&
    looseName(dep.table) === looseName(table);
  for (const dep of deps) {
    switch (dep.kind) {
      case "constant":
      case "function":
        return true;
      case "table":
        if (target.kind === "table" && onTable(dep)) return true;
        break;
      case "column":
        if (target.kind === "table" && onTable(dep)) return true;
        if (
          target.kind === "column" &&
          onTable(dep) &&
          looseName(dep.column) === looseName(target.column)
        ) {
          return true;
        }
        break;
      case "computed-column":
      case "custom-comparison": {
        if (target.kind === "table" && onTable(dep)) return true;
        const same =
          ((target.kind === "computedColumn" &&
            dep.kind === "computed-column") ||
            (target.kind === "customComparison" &&
              dep.kind === "custom-comparison")) &&
          onTable(dep) &&
          looseName(dep.name) === looseName(target.name);
        if (same) return true;
        break;
      }
      default:
        break;
    }
  }
  return (
    change.kind === "rename" &&
    looseName(code).includes(looseName(change.newName))
  );
}

/** Whether `change` may concern code whose text, with the prelude it's
 * checked under, is `text`, as far as its words tell: a computed column or a comparison is only ever used by name,
 * and so is a column that neither links anywhere nor is a key that links lead
 * to. A table is never ruled out by words: a path passes through a join table
 * without naming it (`#tag` from a track goes by way of `track_tag`), so a
 * table is left to the dependencies. False rules the code out; true leaves it
 * to its dependencies. */
export function textMayConcern(
  change: StructureChange,
  tables: readonly SchemaTable[],
  text: string,
): boolean {
  const target = change.target;
  const words = wordsOf(text);
  const renamedTo =
    change.kind === "rename" && words.has(looseName(change.newName));
  if (target.kind === "table") return true;
  let name: string;
  if (target.kind === "computedColumn" || target.kind === "customComparison") {
    name = target.name;
  } else {
    const table = tables.find((t) => sameTable(t.name, target.table));
    const column = table?.columns.find(
      (c) => looseName(c.name) === looseName(target.column),
    );
    const keyed = table?.uniqueConstraints.some((cols) =>
      cols.some((c) => looseName(c) === looseName(target.column)),
    );
    if (!table || !column || column.link !== undefined || keyed) return true;
    name = target.column;
  }
  return renamedTo || words.has(looseName(name));
}

/** Whether `change` may concern one piece of a dependent: by its words
 * (`textMayConcern`), then by its dependencies (`mayConcern`), under the part
 * of the prelude it can use. A piece whose dependencies can't be told (it
 * doesn't compile) may. */
export function pieceMayConcern(
  analyzer: Codemodder,
  cache: PlanCache,
  tables: readonly SchemaTable[],
  dep: Dependent,
  piece: Piece,
  change: StructureChange,
): boolean {
  const code = piece.code.code;
  const prelude = prunedPrelude(dep.parts, code);
  if (!textMayConcern(change, tables, `${code}\n${prelude}`)) return false;
  const deps = dependencies(analyzer, cache, prelude, piece.code);
  return deps.kind === "failing" || mayConcern(deps.deps, change, code);
}

// ── Warming up ──────────────────────────────────────────────────────────────

/** How long the warm-up works before it lets the page have the thread. */
const SLICE_MS = 30;

/** Works out the dependencies of every piece of stored Querydown in `world`
 * into `cache`, and, given the `change` to be planned, modifies each piece they
 * say it concerns, as a plan's first step would: what makes the plan worked
 * out afterwards quick. A few pieces at a time, handing the thread back about
 * every 30 ms. Reports the pieces done to `onProgress`; stops, rejecting with
 * the signal's reason, once `signal` is aborted. */
export async function warmPlanCache(
  analyzer: Codemodder,
  world: StructureWorld,
  cache: PlanCache,
  options: {
    change?: StructureChange;
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
  } = {},
): Promise<void> {
  const { change, signal, onProgress } = options;
  cacheFor(cache, world.schemaJson);
  const initial = worldState(world);
  const pieces = dependentsOf(initial).flatMap((dep) =>
    dep.pieces.map((piece) => ({ dep, piece })),
  );
  const total = pieces.length;
  onProgress?.(0, total);
  const modification = change && querydownModification(change);
  const everything =
    change !== undefined &&
    renameRefused(analyzer, cache, change, initial, true);
  const tables = initial.tables;
  const goingBase = (base: string | undefined) =>
    change?.kind === "remove" &&
    change.target.kind === "table" &&
    base !== undefined &&
    sameTable(base, change.target.table);
  let started = performance.now();
  for (let done = 0; done < total;) {
    signal?.throwIfAborted();
    const { dep, piece } = pieces[done];
    if (!change) {
      dependencies(
        analyzer,
        cache,
        prunedPrelude(dep.parts, piece.code.code),
        piece.code,
      );
    } else if (
      modification &&
      !goingBase(dep.base) &&
      (everything ||
        pieceMayConcern(analyzer, cache, tables, dep, piece, change))
    ) {
      modify(
        analyzer,
        cache,
        prunedPrelude(dep.parts, piece.code.code, change),
        piece.code,
        modification,
      );
    }
    done++;
    if (performance.now() - started >= SLICE_MS && done < total) {
      onProgress?.(done, total);
      await new Promise((resolve) => setTimeout(resolve, 0));
      started = performance.now();
    }
  }
  signal?.throwIfAborted();
  onProgress?.(total, total);
}
