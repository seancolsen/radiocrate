// Planning a structure change: checking every piece of stored Querydown against
// a rename or a removal, and working out, step by step, what the user's chosen
// remedies do in turn. Pure and synchronous: the analyzer is handed in, and the
// world is a plain snapshot. The design is
// `specs/2026-12-structure-change-codemods/spec.md` (§3 is `process`).

import { defsEqual, type QueryDefinition } from "../definition";
import { playlistDefsEqual, type PlaylistDefinition } from "../playlist";
import { splitTableName } from "../schema";
import {
  cacheFor,
  createPlanCache,
  pieceMayConcern,
  modify,
  type PlanCache,
  querydownModification,
  renameRefused,
} from "./analysis";
import { effectsBetween } from "./effects";
import type {
  AlreadyBroken,
  BrokenLine,
  Codemodder,
  PieceName,
  PlanLine,
  PlanNode,
  PlanOperation,
  PlanPage,
  StructureChange,
  StructurePlan,
  StructureTarget,
  StructureWorld,
  UpdatedLine,
} from "./types";
import {
  type Dependent,
  dependentsOf,
  goesWith,
  presetUsers,
  prunedPrelude,
  renamedTable,
  sameTable,
  targetId,
  type WorldState,
  worldState,
} from "./world";

export { createPlanCache, warmPlanCache, type PlanCache } from "./analysis";

// ── Targets ─────────────────────────────────────────────────────────────────

/** How the plan's own reasons name a target, as Querydown's name it. */
function describeTarget(target: StructureTarget): string {
  switch (target.kind) {
    case "table":
      return `the table \`${target.table}\``;
    case "column":
      return `the column \`${target.table}.${target.column}\``;
    case "computedColumn":
      return `the computed column \`${target.table}.${target.name}\``;
    case "customComparison":
      return `the custom comparison \`${target.table}.${target.name}\``;
  }
}

const BASE_GOING = "Its base table is being deleted.";

// ── Analysis of one dependent ───────────────────────────────────────────────

type Analysis =
  | { kind: "unchanged" }
  | {
      kind: "updated";
      pieces: UpdatedLine["pieces"];
      texts: Map<PieceName, string>;
    }
  | { kind: "broken"; pieces: BrokenLine["pieces"] };

interface Ctx {
  analyzer: Codemodder;
  cache: PlanCache;
  chosen: ReadonlySet<string>;
  operations: PlanOperation[];
  alreadyBroken: Map<string, AlreadyBroken>;
  /** Whether to modify only the pieces the change may concern
   * (`pieceMayConcern`), each under the part of the prelude it can use,
   * rather than every piece under the whole prelude. */
  prefilter: boolean;
  tables: WorldState["tables"];
}

function analyze(
  ctx: Ctx,
  dep: Dependent,
  change: StructureChange,
  filter: boolean,
): Analysis {
  const target = change.target;
  if (
    change.kind === "remove" &&
    target.kind === "table" &&
    dep.base !== undefined &&
    sameTable(dep.base, target.table)
  ) {
    return { kind: "broken", pieces: [{ piece: "base", reason: BASE_GOING }] };
  }

  const modification = querydownModification(change);
  const updated: UpdatedLine["pieces"] = [];
  const texts = new Map<PieceName, string>();
  const broken: BrokenLine["pieces"] = [];
  for (const piece of dep.pieces) {
    if (
      filter &&
      !pieceMayConcern(ctx.analyzer, ctx.cache, ctx.tables, dep, piece, change)
    ) {
      continue;
    }
    const result = modify(
      ctx.analyzer,
      ctx.cache,
      ctx.prefilter
        ? prunedPrelude(dep.parts, piece.code.code, change)
        : dep.prelude,
      piece.code,
      modification,
    );
    if (result.kind === "unchanged") continue;
    if (result.kind === "failing") {
      const key = `${dep.info.id}\u0000${piece.name}`;
      if (!ctx.alreadyBroken.has(key)) {
        ctx.alreadyBroken.set(key, {
          dependent: dep.info,
          piece: piece.name,
          reason: result.reason,
          inPrelude: result.inPrelude,
        });
      }
      continue;
    }
    if (result.kind === "refused") {
      broken.push({ piece: piece.name, reason: result.reason });
      continue;
    }
    let after = result.code;
    if (piece.definition) {
      const expression = expressionOf(
        result.code,
        piece.definition.head,
        piece.definition.headAfter(change),
      );
      if (expression === null || expression.trim() === "") {
        broken.push({
          piece: piece.name,
          reason:
            expression === null
              ? "Its definition couldn't be rewritten."
              : `Its definition can't do without ${describeTarget(target)}.`,
        });
        continue;
      }
      after = expression;
    }
    if (after === piece.shown) continue;
    updated.push({ piece: piece.name, before: piece.shown, after });
    texts.set(piece.name, after);
  }

  if (broken.length > 0) return { kind: "broken", pieces: broken };

  if (
    change.kind === "rename" &&
    target.kind === "table" &&
    dep.baseIsStored &&
    dep.base !== undefined &&
    sameTable(dep.base, target.table)
  ) {
    const after = renamedTable(target.table, change.newName);
    updated.push({ piece: "base", before: dep.base, after });
    texts.set("base", after);
  }

  return updated.length > 0
    ? { kind: "updated", pieces: updated, texts }
    : { kind: "unchanged" };
}

/** A modified definition's expression: what follows its head, which is
 * `headAfter` (or, where Querydown has written the new table name in
 * backticks, whatever stands for the table in front of the rest of the
 * head). Null when the result doesn't start with the head at all. */
function expressionOf(
  code: string,
  head: string,
  headAfter: string,
): string | null {
  if (code === "") return "";
  if (code.startsWith(headAfter)) return code.slice(headAfter.length);
  // `#<table>` then the rest: find the rest after the table, however it's
  // written now.
  const dot = head.indexOf(".", head.lastIndexOf("/") + 1);
  if (!code.startsWith("#") || dot === -1) return null;
  const rest = head.slice(dot);
  const at = code.indexOf(rest);
  return at > 0 ? code.slice(at + rest.length) : null;
}

// ── The recursion ───────────────────────────────────────────────────────────

/** Analyzes `change` against every dependent of `world` but those `going`. */
function analyzeAll(
  ctx: Ctx,
  change: StructureChange,
  world: WorldState,
  going: ReadonlySet<string>,
): { dep: Dependent; analysis: Analysis }[] {
  const filter =
    ctx.prefilter &&
    !renameRefused(ctx.analyzer, ctx.cache, change, world, true);
  return dependentsOf(world)
    .filter((dep) => !going.has(dep.info.id))
    .map((dep) => ({ dep, analysis: analyze(ctx, dep, change, filter) }));
}

interface Processed {
  node: PlanNode;
  world: WorldState;
  checked: number;
}

/** The ids of the dependents with a line in `node`'s subtree, below it: those
 * with a broken line, and those with any line. */
function linesBelow(
  lines: readonly PlanLine[],
  broken = new Set<string>(),
  any = new Set<string>(),
): { broken: Set<string>; any: Set<string> } {
  for (const line of lines) {
    if (line.kind !== "broken" || !line.child) continue;
    for (const below of line.child.lines) {
      any.add(below.dependent.id);
      if (below.kind === "broken") broken.add(below.dependent.id);
    }
    linesBelow(line.child.lines, broken, any);
  }
  return { broken, any };
}

/** Spec §3's `process`: the node for `change` in `world`, and the world after
 * it, with every remedy the user ticked carried out first, deepest first.
 *
 * Each record shows once: a broken line whose record a remedy's own step
 * below has shown (or taken) is left to that step, unless the change still
 * breaks it here. */
function processChange(
  ctx: Ctx,
  change: StructureChange,
  initial: WorldState,
  going: ReadonlySet<string>,
): Processed {
  let world = initial;
  // The change's own record (a computed column or comparison renamed or
  // removed) is left out of this step and every one below it: the change
  // itself takes care of it.
  const self = targetId(change.target);
  const excluded = new Set(going);
  if (self !== undefined) excluded.add(self);

  let outcomes = analyzeAll(ctx, change, world, excluded);
  const checked = outcomes.length;
  const broken = new Map<string, BrokenLine>();
  /** The records whose remedy ran here, and stay: reset or cleared. */
  const kept = new Set<string>();
  /** The records whose remedy ran here. */
  const remediedHere = new Set<string>();
  for (;;) {
    let remedied = false;
    for (const { dep, analysis } of outcomes) {
      if (analysis.kind !== "broken" || broken.has(dep.info.id)) continue;
      const chosen = dep.remedy !== null && ctx.chosen.has(dep.info.id);
      const line: BrokenLine = {
        kind: "broken",
        dependent: dep.info,
        reason: analysis.pieces[0].reason,
        pieces: analysis.pieces,
        remedy: dep.remedy,
        chosen,
      };
      broken.set(dep.info.id, line);
      if (!chosen) continue;
      // An earlier remedy's step may have taken it already.
      const current = dependentsOf(world).find(
        (d) => d.info.id === dep.info.id,
      );
      if (!current) continue;
      const applied = applyRemedy(
        ctx,
        current,
        world,
        analysis.pieces.map((p) => p.piece),
        excluded,
      );
      world = applied.world;
      if (applied.child) line.child = applied.child;
      remediedHere.add(dep.info.id);
      if (dep.remedy === "reset" || dep.remedy === "clearSection") {
        kept.add(dep.info.id);
      }
      remedied = true;
    }
    if (!remedied) break;
    outcomes = analyzeAll(ctx, change, world, excluded);
  }

  const below = linesBelow([...broken.values()]);
  const finals = new Map(outcomes.map((o) => [o.dep.info.id, o]));
  const lines: PlanLine[] = [];
  const updated: PlanLine[] = [];
  const write = (dep: Dependent, texts: ReadonlyMap<PieceName, string>) => {
    world = dep.write(world, texts);
  };
  for (const [id, line] of broken) {
    const final = finals.get(id);
    if (remediedHere.has(id)) {
      lines.push(line);
      if (kept.has(id) && final?.analysis.kind === "updated") {
        line.updated = final.analysis.pieces;
        write(final.dep, final.analysis.texts);
      }
      continue;
    }
    // Gone: a remedy's step below took it, and shows it.
    if (!final) continue;
    // Shown broken below, where its checkbox is.
    if (below.broken.has(id)) {
      if (final.analysis.kind === "updated") {
        updated.push({
          kind: "updated",
          dependent: final.dep.info,
          pieces: final.analysis.pieces,
        });
        write(final.dep, final.analysis.texts);
      }
      continue;
    }
    if (final.analysis.kind === "broken" || !below.any.has(id)) {
      lines.push(line);
      continue;
    }
    // A step below rewrote it, and the change no longer breaks it.
    if (final.analysis.kind === "updated") {
      updated.push({
        kind: "updated",
        dependent: final.dep.info,
        pieces: final.analysis.pieces,
      });
      write(final.dep, final.analysis.texts);
    }
  }
  for (const { dep, analysis } of outcomes) {
    if (analysis.kind !== "updated" || broken.has(dep.info.id)) continue;
    updated.push({
      kind: "updated",
      dependent: dep.info,
      pieces: analysis.pieces,
    });
    write(dep, analysis.texts);
  }
  return { node: { change, lines: [...lines, ...updated] }, world, checked };
}

function applyRemedy(
  ctx: Ctx,
  dep: Dependent,
  world: WorldState,
  broken: readonly PieceName[],
  going: ReadonlySet<string>,
): { world: WorldState; child?: PlanNode } {
  const info = dep.info;
  if (dep.remedy === "remove" && dep.asTarget) {
    const below = new Set(going);
    below.add(info.id);
    const removal: StructureChange = { kind: "remove", target: dep.asTarget };
    const processed = processChange(ctx, removal, world, below);
    const { schema, table } = splitTableName(dep.asTarget.table);
    ctx.operations.push({
      op:
        dep.asTarget.kind === "computedColumn"
          ? "dropComputedColumn"
          : "dropCustomComparison",
      schemaName: schema,
      tableName: table,
      name: "name" in dep.asTarget ? dep.asTarget.name : "",
    });
    // Found afresh: the removal's own step may have rewritten others.
    const current = dependentsOf(processed.world).find(
      (d) => d.info.id === info.id,
    );
    return {
      world: current
        ? current.remedied(processed.world, broken)
        : processed.world,
      child: processed.node,
    };
  }
  if (info.kind === "preset") {
    const lines: PlanLine[] = presetUsers(world, info.presetId).map(
      ({ info: user, sections }) => ({
        kind: "dereferenced",
        dependent: user,
        sections,
      }),
    );
    return {
      world: dep.remedied(world, broken),
      child: { change: { kind: "deletePreset", preset: info }, lines },
    };
  }
  return { world: dep.remedied(world, broken) };
}

// ── The plan ────────────────────────────────────────────────────────────────

/** Plans `change` against everything in `world` holding Querydown, with the
 * remedies the user has ticked (`chosen`, by dependent id). Every analysis is
 * against the schema as it is now, which `analyzer` was made for.
 *
 * Only the pieces whose dependencies concern the change are modified, each
 * under only the part of the prelude it can use, which is what makes a plan
 * quick: `prefilter: false` modifies every piece under the whole prelude, for
 * comparison. A cache warmed up first (`warmPlanCache`) has the first step's
 * answers already. */
export function planStructureChange(
  analyzer: Codemodder,
  world: StructureWorld,
  change: StructureChange,
  chosen: ReadonlySet<string>,
  cache: PlanCache = createPlanCache(),
  options: { prefilter?: boolean } = {},
): StructurePlan {
  cacheFor(cache, world.schemaJson);
  const initial = worldState(world);
  const ctx: Ctx = {
    analyzer,
    cache,
    chosen,
    operations: [],
    alreadyBroken: new Map(),
    prefilter: options.prefilter ?? true,
    tables: initial.tables,
  };
  const going = goesWith(initial, change);
  const processed = processChange(
    ctx,
    change,
    initial,
    new Set(going.map((info) => info.id)),
  );
  return {
    root: processed.node,
    alreadyBroken: [...ctx.alreadyBroken.values()],
    goesWith: going,
    checkedCount: processed.checked,
    effects: {
      operations: ctx.operations,
      ...effectsBetween(initial, processed.world),
    },
  };
}

/** An open query or playlist page, as {@link pagesToCheck} reads it. */
export type PageTab =
  | {
      kind: "query";
      id: string;
      name: string;
      persisted: boolean;
      saved: QueryDefinition;
      live: QueryDefinition;
    }
  | {
      kind: "playlist";
      id: string;
      name: string;
      saved: PlaylistDefinition;
      live: PlaylistDefinition;
    };

/** The pages a plan checks, of the open ones: each never saved, or with a
 * working definition other than its saved one. A page whose working
 * definition is its saved one follows its source instead. */
export function pagesToCheck(tabs: readonly PageTab[]): PlanPage[] {
  const pages: PlanPage[] = [];
  for (const tab of tabs) {
    if (tab.kind === "query") {
      if (tab.persisted && defsEqual(tab.saved, tab.live)) continue;
      pages.push({
        kind: "query",
        tabId: tab.id,
        name: tab.name,
        live: tab.live,
      });
    } else {
      if (playlistDefsEqual(tab.saved, tab.live)) continue;
      pages.push({
        kind: "playlist",
        tabId: tab.id,
        name: tab.name,
        live: tab.live,
      });
    }
  }
  return pages;
}
