// Contextual queries: queries the user writes to run in the context of one record,
// shown in the record editor as fields of every record of one table
// (`contextual_query` in the database, migration 0012). The query reaches the
// record it's shown on through `@id`, which is defined as the record's primary
// key ahead of running it — so `artist.id:=@id`, written on a query of credits shown
// on artists, lists the artist's credits.
//
// Pure, like the rest of `query/`: the app store holds the queries and writes
// them, and the record form runs them (`stores/recordForm/model.ts`).

import type { Preset } from "api-client";
import {
  assemble,
  emptyDefinition,
  toFullQuery,
  type QueryDefinition,
  type Section,
} from "./definition";
import { defaultEmbedSections, embedSpec } from "./embeddedRecord";
import {
  quoteValue,
  type ContextQueryField,
  type RecordQuery,
} from "./recordForm";
import {
  identifyingColumns,
  schemaLinks,
  primaryKey,
  type SchemaTable,
} from "./schema";

/** One contextual query, as it's in force: one of the user's own, or one of
 * the app's (`builtIns/contextualQueries.ts`) with the user's override of it
 * applied. */
export interface ContextualQuery {
  id: string;
  /** The table on whose records the query shows. */
  tableName: string;
  /** The field's label. */
  name: string;
  /** What it runs. Its base is the table it lists, not {@link tableName}. */
  definition: QueryDefinition;
  /** Whether it's one of the app's, which the user can override (rename,
   * rewrite) and reset, but not remove. */
  builtIn: boolean;
  /** Whether it's one of the app's that the user has overridden. */
  customized: boolean;
}

/** One row of `metadata.contextual_query`, as stored. With the id of one of
 * the app's queries, it's the user's override of that query, each null
 * column meaning "the app's", and its `tableName` is the app's whatever it
 * says. With any other id, it's one of the user's own queries: a null `name`
 * is the default name, and a null `definition` a query not yet written. */
export interface ContextualQueryRow {
  id: string;
  tableName: string;
  name: string | null;
  definition: QueryDefinition | null;
}

/** What a contextual query is called until the user names it. */
export const DEFAULT_CONTEXTUAL_QUERY_NAME = "query";

/** The variable the query reaches its record through. */
export const ID_VARIABLE = "@id";

/** The key a contextual query's field goes by within a record's form. Columns are
 * named like identifiers and a multi-record field's key starts with `#`, so this
 * can't collide with either. */
export function contextFieldKey(queryId: string): string {
  return `@${queryId}`;
}

/** The column `@id` holds the value of for a record of `table`: its single-column
 * primary key. Undefined for a table without one, whose records can't have
 * contextual queries — there would be no one value for `@id` to be. */
export function contextKeyColumn(
  tables: readonly SchemaTable[],
  table: string,
): string | undefined {
  const found = tables.find((t) => t.name === table);
  return found && primaryKey(found);
}

/** The fields `queries` add to the form of a record of `table`, in their default
 * order: by name. None for a table whose records can't have any. */
export function contextFields(
  tables: readonly SchemaTable[],
  table: string,
  queries: readonly ContextualQuery[],
): ContextQueryField[] {
  if (contextKeyColumn(tables, table) === undefined) return [];
  return queries
    .filter((query) => query.tableName === table)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .map((query) => {
      const base = query.definition.base.trim();
      const listed = tables.find((t) => t.name === base);
      return {
        kind: "contextQuery",
        key: contextFieldKey(query.id),
        label: query.name,
        queryId: query.id,
        builtIn: query.builtIn,
        table: base,
        keyColumns: listed ? identifyingColumns(listed) : [],
      };
    });
}

/** The tables a contextual query can list: those whose records can be told apart,
 * which is what lets each of them open into its own form. */
export function listableTables(
  tables: readonly SchemaTable[],
): readonly SchemaTable[] {
  return tables.filter((t) => identifyingColumns(t).length > 0);
}

/** The definitions a contextual query runs under, on the record whose key is
 * `value`: the user's prelude, then `@id`. Defined last, so that it wins over a
 * prelude defining an `@id` of its own. */
export function contextDefinitions(prelude: string, value: string): string {
  const id = `${ID_VARIABLE} = ${quoteValue(value, "'")}`;
  return prelude.trim() === "" ? id : `${prelude}\n${id}`;
}

/** Whether a contextual query has a filter to run with. One without would list
 * every record of its table, which is never what a query about one record wants,
 * and could be a great many — so it doesn't run at all. */
export function isRunnable(def: QueryDefinition): boolean {
  return def.filter.custom.trim() !== "" || def.filter.presets.length > 0;
}

/** The Querydown its editor shows for one section: the filter's own conditions,
 * or a sort or display written out. A section holding a preset shows empty —
 * writing replaces it. */
export function sectionText(def: QueryDefinition, section: Section): string {
  if (section === "filter") return def.filter.custom;
  const content = def[section];
  return "custom" in content ? content.custom : "";
}

/** `def` with one section's Querydown replaced by `text`. */
export function withSectionText(
  def: QueryDefinition,
  section: Section,
  text: string,
): QueryDefinition {
  if (section === "filter") {
    return { ...def, filter: { ...def.filter, custom: text } };
  }
  return { ...def, [section]: { custom: text } };
}

/** One step along the schema's links, from one table to the next: out through
 * one of the table's own link columns (to the table it's named after), or back
 * from a table holding a link column named after this one. */
export type LinkStep =
  { kind: "out"; column: string } | { kind: "in"; table: string };

/** The shortest walk along the schema's links from table `from` to table `to`,
 * each link walked either way; `[]` when they're the same table, and undefined
 * when nothing connects them. Among walks of the same length, the first found
 * wins, trying a table's own link columns (in column order) ahead of the tables
 * linking to it (in table order). */
export function linkPath(
  tables: readonly SchemaTable[],
  from: string,
  to: string,
): LinkStep[] | undefined {
  const links = schemaLinks(tables);
  const reached = new Map<string, LinkStep[]>([[from, []]]);
  const queue = [from];
  for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
    const path = reached.get(at)!;
    if (at === to) return path;
    const steps: [string, LinkStep][] = [
      ...links
        .filter((l) => l.fromTable === at)
        .map((l): [string, LinkStep] => [
          l.toTable,
          { kind: "out", column: l.fromColumn },
        ]),
      ...links
        .filter((l) => l.toTable === at)
        .map((l): [string, LinkStep] => [
          l.fromTable,
          { kind: "in", table: l.fromTable },
        ]),
    ];
    for (const [next, step] of steps) {
      if (reached.has(next)) continue;
      reached.set(next, [...path, step]);
      queue.push(next);
    }
  }
  return undefined;
}

/** A filter on `path` that holds `condition` at its far end. Links walked out
 * are a dotted path (`track.album.…`), and links walked back are "has at least
 * one" (`++#credit{…}`), whose braces hold the rest. Links walked out ahead of
 * one walked back hold it in braces of their own (`track{++#playlist_track{…}}`).
 */
function filterAlong(path: readonly LinkStep[], condition: string): string {
  const columns: string[] = [];
  let i = 0;
  for (; i < path.length; i++) {
    const step = path[i]!;
    if (step.kind !== "out") break;
    columns.push(step.column);
  }
  const back = path[i];
  if (back?.kind !== "in") return [...columns, condition].join(".");
  const inner = `++#${back.table}{${filterAlong(path.slice(i + 1), condition)}}`;
  return columns.length === 0 ? inner : `${columns.join(".")}{${inner}}`;
}

/** A guess at what a new contextual query on the records of `table`, listing
 * records of `base`, is after: the records of `base` the schema's links connect
 * to the record, by the shortest way they do. Listing credits on a track:
 *
 * ```
 * track.id:@id
 * ```
 *
 * And albums on an artist (albums with a track with a credit to the artist):
 *
 * ```
 * ++#track{++#credit{artist.id:@id}}
 * ```
 *
 * Empty when there's no guess to make: when nothing connects the two tables,
 * when `table` has no key for `@id` to hold, and when `base` is `table` itself,
 * whose only record connected to the record is the record. */
export function seedFilter(
  tables: readonly SchemaTable[],
  table: string,
  base: string,
): string {
  if (base === table) return "";
  const key = contextKeyColumn(tables, table);
  if (key === undefined) return "";
  const path = linkPath(tables, base, table);
  if (path === undefined) return "";
  const type = tables
    .find((t) => t.name === table)
    ?.columns.find((c) => c.name === key)?.type;
  // `:` is a substring match on text; on a UUID it's equality already.
  const equals = (type ?? "").toUpperCase() === "UUID" ? ":" : ":=";
  return filterAlong(path, `${key}${equals}${ID_VARIABLE}`);
}

/** A new definition for a contextual query on the records of `table`, listing
 * records of `base`: the filter {@link seedFilter} guesses at, and the sort and
 * display a multi-record field of `base` would start from. */
export function seedDefinition(
  tables: readonly SchemaTable[],
  table: string,
  base: string,
): QueryDefinition {
  const listed = tables.find((t) => t.name === base);
  const sections = defaultEmbedSections(
    embedSpec(tables, base),
    listed ? identifyingColumns(listed) : [],
  );
  return {
    ...emptyDefinition(),
    base,
    filter: { custom: seedFilter(tables, table, base), presets: [] },
    sort: { custom: sections.sorting },
    display: { custom: sections.display },
  };
}

/** The query listing a contextual query's records: its own filter and sort, with
 * the key of each record displayed ahead of what the query displays — which is
 * what each row's embedded record shows — so the row can be opened into the
 * record's form. A query displaying nothing shows `fallbackDisplay`, which is what
 * an embedded record of that table shows by default.
 *
 * The result's columns are positional: `keyColumns` first, then the rest. The
 * preview is on a line of its own, so a `//` comment ending what the user wrote
 * doesn't swallow the keys.
 *
 * No `keyColumns` gives the query as the user wrote it — what's run when the
 * display won't take the key: a grouped query's (`$role \g $%count`), where
 * every column has to be grouped by or aggregated, and whose rows aren't records
 * to open anyway.
 *
 * Throws, as `assemble` does, on a definition with no base or a dangling preset,
 * and on a full-mode definition, which has no sections to add the keys to. */
export function contextRowsQuery(
  def: QueryDefinition,
  presets: readonly Preset[],
  keyColumns: readonly string[],
  definitions: string,
  fallbackDisplay: string,
): RecordQuery {
  const a = assemble(def, [...presets]);
  if (a.kind === "full") {
    throw new Error("A contextual query can't be a full Querydown query.");
  }
  const display = a.display.text.trim() || fallbackDisplay;
  return {
    base: a.base,
    filter: a.filter.text,
    sort: a.sort.text,
    display: [keyColumns.map((c) => `$${c}`).join(" "), display]
      .filter((part) => part !== "")
      .join("\n"),
    definitions,
  };
}

/** A contextual query as a query of its own, for a query tab: the whole query
 * written out, with `@id` defined ahead of it as the record's key. A tab has no
 * definitions of its own to hold `@id` in, which is why this is one full Querydown
 * query rather than sections. */
export function contextTabDefinition(
  def: QueryDefinition,
  presets: readonly Preset[],
  value: string,
): QueryDefinition {
  return {
    ...emptyDefinition(),
    base: def.base,
    full: `${contextDefinitions("", value)}\n${toFullQuery(def, presets)}`,
  };
}
