// What a plan writes: the difference between the world before it and the world
// after, as the `ddl` request's rewrites and what the store updates its open
// tabs with. A record removed by an operation (a computed column or comparison
// a remedy dropped) is left to the operation.

import type { FieldRef } from "api-client";
import { definitionToStored, type QueryDefinition } from "../definition";
import { fieldRefFromKey } from "./world";
import { playlistDefinitionToStored } from "../playlist";
import { tableRef } from "../schema";
import { QUERYDOWN_SETTINGS } from "../tableSettings";
import type { PlanEffects, PlanRewrite, SourceEffect } from "./types";
import type { WorldState } from "./world";

type Keyed = { schemaName: string; tableName: string; name: string };
const rowKey = (row: Keyed) =>
  `${row.schemaName}\u0000${row.tableName}\u0000${row.name}`;

export function effectsBetween(
  before: WorldState,
  after: WorldState,
): Omit<PlanEffects, "operations"> {
  const rewrites: PlanRewrite[] = [];
  const deletions: PlanRewrite[] = [];
  const sources: SourceEffect[] = [];

  const sourcesAfter = new Map(after.sources.map((s) => [s.id, s]));
  for (const source of before.sources) {
    const next = sourcesAfter.get(source.id);
    if (!next) {
      if (source.kind === "query") {
        deletions.push({ kind: "deleteQuery", id: source.id });
        sources.push({ id: source.id, kind: "query", deleted: true });
      }
      continue;
    }
    if (next === source) continue;
    if (source.kind === "query" && next.kind === "query") {
      const definition = definitionToStored(next.def);
      if (definition === definitionToStored(source.def)) continue;
      rewrites.push({ kind: "queryDefinition", id: source.id, definition });
      sources.push({ id: source.id, kind: "query", definition: next.def });
    } else if (source.kind === "playlist" && next.kind === "playlist") {
      const definition = playlistDefinitionToStored(next.def);
      if (definition === playlistDefinitionToStored(source.def)) continue;
      rewrites.push({ kind: "playlistDefinition", id: source.id, definition });
      sources.push({ id: source.id, kind: "playlist", definition: next.def });
    }
  }

  const presetsAfter = new Map(after.presets.map((p) => [p.id, p]));
  for (const preset of before.presets) {
    const next = presetsAfter.get(preset.id);
    if (!next) deletions.push({ kind: "deletePreset", id: preset.id });
    else if (next.definition !== preset.definition) {
      rewrites.push({
        kind: "presetDefinition",
        id: preset.id,
        definition: next.definition,
      });
    }
  }

  const computedAfter = new Map(
    after.computedColumns.map((r) => [rowKey(r), r]),
  );
  for (const row of before.computedColumns) {
    const next = computedAfter.get(rowKey(row));
    if (next && next.expression !== row.expression) {
      rewrites.push({
        kind: "computedColumnExpression",
        schemaName: row.schemaName,
        tableName: row.tableName,
        name: row.name,
        expression: next.expression,
      });
    }
  }

  const comparisonsAfter = new Map(
    after.customComparisons.map((r) => [rowKey(r), r]),
  );
  for (const row of before.customComparisons) {
    const next = comparisonsAfter.get(rowKey(row));
    if (next && next.expression !== row.expression) {
      rewrites.push({
        kind: "customComparisonExpression",
        schemaName: row.schemaName,
        tableName: row.tableName,
        name: row.name,
        expression: next.expression,
      });
    }
  }

  for (const [table, settings] of Object.entries(before.tableSettings)) {
    const next = after.tableSettings[table];
    if (!next || next === settings) continue;
    for (const setting of QUERYDOWN_SETTINGS) {
      if (next[setting] === settings[setting]) continue;
      rewrites.push({
        kind: "tableQuerydown",
        ...tableRef(table),
        setting,
        text: next[setting],
      });
    }
  }

  for (const [table, fields] of Object.entries(before.fieldMetadata)) {
    const nextFields = after.fieldMetadata[table];
    if (!nextFields || nextFields === fields) continue;
    for (const [key, metadata] of Object.entries(fields)) {
      const next = nextFields[key];
      if (
        !next ||
        ((next.sorting ?? null) === (metadata.sorting ?? null) &&
          (next.display ?? null) === (metadata.display ?? null))
      ) {
        continue;
      }
      const field: FieldRef | undefined = fieldRefFromKey(key);
      if (!field) continue;
      rewrites.push({
        kind: "fieldQuerydown",
        ...tableRef(table),
        field,
        sorting: next.sorting ?? null,
        display: next.display ?? null,
      });
    }
  }

  const contextualAfter = new Map(
    after.contextualQueries.map((q) => [q.id, q]),
  );
  for (const query of before.contextualQueries) {
    const next = contextualAfter.get(query.id);
    if (!next) {
      deletions.push({ kind: "deleteContextualQuery", id: query.id });
      continue;
    }
    if (next === query) continue;
    const stored = (def: QueryDefinition | null) =>
      def === null ? null : definitionToStored(def);
    const definition = stored(next.definition);
    if (definition === stored(query.definition)) continue;
    rewrites.push({ kind: "contextualQuery", id: query.id, definition });
  }

  // An empty prelude has no row to rewrite (and one emptied deletes it).
  if (before.userPrelude !== "" && after.userPrelude !== before.userPrelude) {
    rewrites.push({ kind: "prelude", text: after.userPrelude });
  }

  const pagesAfter = new Map(after.pages.map((p) => [p.tabId, p]));
  const pages: PlanEffects["pages"] = [];
  for (const page of before.pages) {
    const next = pagesAfter.get(page.tabId);
    if (next && next !== page)
      pages.push({ tabId: page.tabId, live: next.live });
  }

  return { rewrites: [...rewrites, ...deletions], pages, sources };
}
