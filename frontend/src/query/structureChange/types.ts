// The shapes of a structure change's plan: what the user asked to rename or
// remove, the stored Querydown it was checked against, and what the plan says
// will happen to each piece of it. See `plan.ts`, and
// `specs/2026-12-structure-change-codemods/spec.md`.

import type {
  ComputedColumnRow,
  CustomComparisonRow,
  DdlOperation,
  DdlRewrite,
  FieldRef,
  Preset,
  Source,
  TableQuerydownSetting,
} from "api-client";
import type {
  QuerydownAnalysis,
  QuerydownAnalysisRequest,
  QuerydownCode,
  QuerydownModification,
  QuerydownModOutcome,
} from "querydown-js";
import type { ContextualQueryRow } from "../contextualQuery";
import type { QueryDefinition, Section } from "../definition";
import type { OverridesByTable } from "../fieldMetadata";
import type { PageDefinition, PlaylistDefinition } from "../playlist";
import type { SchemaTable } from "../schema";
import type { TableSettingsByTable } from "../tableSettings";

// ── The change ──────────────────────────────────────────────────────────────

/** What a change renames or removes. Every `table` is named as the app names
 * tables (`track`, `/lastfm/scrobble`). */
export type StructureTarget =
  | { kind: "table"; table: string }
  | { kind: "column"; table: string; column: string }
  | { kind: "computedColumn"; table: string; name: string }
  | { kind: "customComparison"; table: string; name: string };

/** A rename gives the target `newName`, its last name only: a table stays in
 * its schema, and a column on its table. */
export type StructureChange =
  | { kind: "rename"; target: StructureTarget; newName: string }
  | { kind: "remove"; target: StructureTarget };

// ── What it's checked against ───────────────────────────────────────────────

/** An open page holding a definition the database doesn't: one never saved, or
 * a saved one whose working definition differs from the saved one. The store
 * passes only these (`pagesToCheck`); a page whose working definition is the
 * saved one follows its source. */
export type PlanPage = { tabId: string; name: string } & (
  | { kind: "query"; live: QueryDefinition }
  | { kind: "playlist"; live: PlaylistDefinition }
);

/** A plain snapshot of everything holding stored Querydown, as the app store
 * holds it. Planning never changes it. */
export interface StructureWorld {
  /** The schema the analyzer was made for. Only a {@link PlanCache} reads it:
   * results kept for one schema aren't reused for another. */
  schemaJson: string;
  /** Every table, of every schema (the store's `schema.allTables`). */
  tables: readonly SchemaTable[];
  tableSettings: TableSettingsByTable;
  computedColumns: readonly ComputedColumnRow[];
  customComparisons: readonly CustomComparisonRow[];
  userPrelude: string;
  presets: readonly Preset[];
  sources: readonly Pick<Source, "id" | "kind" | "name" | "definition">[];
  pages: readonly PlanPage[];
  fieldMetadata: OverridesByTable;
  /** The user's rows: their own queries, and their overrides of the app's. */
  contextualQueries: readonly ContextualQueryRow[];
}

/** What analyzes and modifies Querydown code: `QuerydownAnalyzer` is one. */
export interface Codemodder {
  modify(
    prelude: string,
    code: QuerydownCode,
    modification: QuerydownModification,
  ): QuerydownModOutcome;
  analyze(
    prelude: string,
    code: QuerydownCode,
    request: QuerydownAnalysisRequest,
  ): QuerydownAnalysis;
}

// ── Dependents ──────────────────────────────────────────────────────────────

/** A stored record holding Querydown that may name a target, as the review
 * names it. `id` is stable across plans: what `chosen` holds.
 *
 * - `query:<sourceId>`, `playlist:<sourceId>`: a saved query or playlist.
 * - `page:<tabId>`: an open page's working definition.
 * - `preset:<id>`.
 * - `computed:<table>/<name>`, `comparison:<table>/<name>`: a computed column
 *   or custom comparison with an expression of the user's (one of the user's
 *   own, or their override of one of the app's: `builtIn`).
 * - `setting:<table>/<setting>`: a table's customized Querydown setting.
 * - `field:<table>/<fieldRefKey>`: a related-record field's sort and display.
 * - `contextual:<id>`: a contextual query of the user's own, or their
 *   override of the query of one of the app's (`builtIn`).
 * - `prelude`: the user's Querydown prelude. */
export type DependentInfo =
  | { id: string; kind: "query"; sourceId: string; name: string }
  | { id: string; kind: "playlist"; sourceId: string; name: string }
  | {
      id: string;
      kind: "page";
      tabId: string;
      pageKind: "query" | "playlist";
      name: string;
    }
  | {
      id: string;
      kind: "preset";
      presetId: string;
      name: string;
      table: string;
      section: Section;
    }
  | {
      id: string;
      kind: "computed";
      table: string;
      name: string;
      builtIn: boolean;
    }
  | {
      id: string;
      kind: "comparison";
      table: string;
      name: string;
      builtIn: boolean;
    }
  | {
      id: string;
      kind: "setting";
      table: string;
      setting: TableQuerydownSetting;
    }
  | { id: string; kind: "field"; table: string; field: FieldRef }
  | {
      id: string;
      kind: "contextual";
      contextualId: string;
      /** The table on whose records it shows. */
      table: string;
      name: string;
      builtIn: boolean;
    }
  | { id: "prelude"; kind: "prelude" };

/** One piece of a dependent's Querydown: a section of a query, playlist,
 * preset, field or record picker (`filter`, `sort`, `display`), a whole
 * full-mode query (`full`), a definition's expression or the user's prelude
 * (`definition`), or a builder query's base table (`base`, which isn't
 * Querydown, but a table rename rewrites it). */
export type PieceName =
  "filter" | "sort" | "display" | "full" | "definition" | "base";

/** What can be done about a broken dependent:
 *
 * - `delete`: a saved query, a preset or a contextual query;
 * - `remove`: the user's own computed column or custom comparison, which is a
 *   target itself, so its removal is checked in turn;
 * - `reset`: an override of the app's computed column, comparison or
 *   contextual query, a table setting, or a field's sort and display, back to
 *   the default;
 * - `clearSection`: a playlist's broken section;
 * - `null`: nothing (an open page's draft, the user's prelude): it's left
 *   broken. */
export type Remedy = "delete" | "remove" | "reset" | "clearSection" | null;

// ── The plan ────────────────────────────────────────────────────────────────

/** A preset deleted as a remedy: its node lists the records that lose their
 * reference to it. */
export interface PresetDeletion {
  kind: "deletePreset";
  preset: Extract<DependentInfo, { kind: "preset" }>;
}

/** One step of the plan, and what it does to each record it changes or
 * breaks. */
export interface PlanNode {
  change: StructureChange | PresetDeletion;
  lines: PlanLine[];
}

export type PlanLine = UpdatedLine | BrokenLine | DereferencedLine;

/** A dependent the step rewrites: each piece that changes, before and after.
 * A definition's piece is its expression alone (or the whole of the user's
 * prelude). */
export interface UpdatedLine {
  kind: "updated";
  dependent: DependentInfo;
  pieces: { piece: PieceName; before: string; after: string }[];
}

/** A dependent the step can't adapt. */
export interface BrokenLine {
  kind: "broken";
  dependent: DependentInfo;
  /** Why: the first broken piece's reason. */
  reason: string;
  /** Each broken piece, and why: Querydown's reason, or the plan's own. */
  pieces: { piece: PieceName; reason: string }[];
  remedy: Remedy;
  /** Whether the user ticked its remedy. Always false without one. */
  chosen: boolean;
  /** What the remedy does in turn: the removal of a computed column or
   * comparison, checked against everything else, or a preset's deletion.
   * Only when chosen. */
  child?: PlanNode;
  /** The pieces its remedy left (a `reset` or `clearSection` resets only
   * the broken ones), as the change rewrites them. Only when chosen, and
   * only when the change rewrites any. */
  updated?: UpdatedLine["pieces"];
}

/** A record losing its reference to a deleted preset: each of its sections
 * that held it. */
export interface DereferencedLine {
  kind: "dereferenced";
  dependent: DependentInfo;
  sections: Section[];
}

/** A piece that doesn't compile now, so it couldn't be checked: it's left as
 * it is. `inPrelude` when the error is in the prelude it's checked under,
 * rather than in the piece. */
export interface AlreadyBroken {
  dependent: DependentInfo;
  piece: PieceName;
  reason: string;
  inPrelude: boolean;
}

/** A removal of a computed column or comparison that a remedy chose, as the
 * `ddl` request's operation. */
export type PlanOperation = Extract<
  DdlOperation,
  { op: "dropComputedColumn" | "dropCustomComparison" }
>;

/** One write to stored Querydown, or a deletion, as the `ddl` request's
 * `rewrites` take it. Each names its record as it is before the change, and
 * matches exactly one stored row. */
export type PlanRewrite = DdlRewrite;

/** A source the plan changes, for the store to update its open tab with. */
export type SourceEffect =
  | { id: string; kind: "query"; definition: QueryDefinition }
  | { id: string; kind: "playlist"; definition: PlaylistDefinition }
  | { id: string; kind: "query"; deleted: true };

/** Everything the plan writes, from the world before it to the world after. */
export interface PlanEffects {
  /** The removals the remedies chose, in the order to run them: deepest
   * first. The change itself isn't among them. */
  operations: PlanOperation[];
  /** Each changed record's final text, and each deleted record. */
  rewrites: PlanRewrite[];
  /** The open pages whose working definitions change. */
  pages: { tabId: string; live: PageDefinition }[];
  /** The saved queries and playlists that change or go. */
  sources: SourceEffect[];
}

export interface StructurePlan {
  root: PlanNode;
  alreadyBroken: AlreadyBroken[];
  /** Records the server drops along with a dropped table or column, which
   * aren't checked: what's customized about the table's (or column's) fields,
   * the table's settings, computed columns, comparisons and contextual
   * queries. Only those holding Querydown. */
  goesWith: DependentInfo[];
  /** How many dependents the change was checked against. */
  checkedCount: number;
  effects: PlanEffects;
}
