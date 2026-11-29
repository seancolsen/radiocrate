// Schema introspection, ported from the shared `introspection` crate
// (`introspection/src/lib.rs`, `resources/duckdb.sql`).
//
// RadioCrate declares no foreign keys (DuckDB can't update FK-referenced rows),
// so its links are declared in `metadata.relationship` instead, each from one
// column to the primary key of the table it names. The introspection SQL reads
// them into the document's `links`, in the shape the Querydown compiler takes,
// so the document goes to the compiler as it is; parsing it puts each link on
// the column it starts from (`SchemaColumn.link`), for the record editor.
//
// Schemas: the JSON lists the tables of every schema, so Querydown can query
// `#/metadata/field` as well as `#track`. A table outside the current schema
// (`main`) carries a `schema` path, and so does each end of a link to or from
// one. The app names a table as Querydown does after the `#`: alone in the
// current schema (`track`), by its schema in another (`/lastfm/scrobble`) — see
// `qualifiedTableName`. `parseSchemaTables` returns the current schema's
// tables alone: those a row of results offers to edit records of. The record
// editor, and the lists of tables (a query's base, the Data structure page),
// add the other schemas' from `parseOtherSchemaTables`, so a form follows a
// link wherever its ends are.
//
// It also carries the record-identity convention (`primaryKey` /
// `identifyingColumns`), which decides what counts as "the primary key" of a
// table — the question the record editor and the results context menu both
// hang off.

/** The introspection SQL, copied verbatim from
 * `introspection/resources/duckdb.sql` without its comments (schema.test.ts
 * holds the two together). Returns a single row with a single JSON text cell
 * describing every table/column of every schema in the database, but for the
 * system schemas and the `temp` database, and every link declared in
 * `metadata.relationship`. A table outside the current schema (`main`) carries
 * its schema as a path, as in `"schema": ["metadata"]`, and so does each end of
 * a link to or from one. */
export const INTROSPECTION_SQL = `WITH
  -- Where each schema is, as Querydown writes it: the names before the table's.
  schemas AS (
    SELECT DISTINCT
      table_catalog,
      table_schema,
      CASE
        WHEN table_catalog = current_database() AND table_schema = current_schema() THEN []
        WHEN table_catalog = current_database() THEN [table_schema]
        ELSE [table_catalog, table_schema]
      END AS path
    FROM information_schema.tables
    WHERE table_catalog NOT IN ('system', 'temp')
      AND table_schema NOT IN ('information_schema', 'pg_catalog')
  ),
  tables AS (
    SELECT
      c.table_catalog,
      c.table_schema,
      c.table_name,
      s.path,
      list(
        struct_pack(
          name := c.column_name,
          "type" := c.data_type,
          nullable := (c.is_nullable = 'YES'),
          "default" := c.column_default
        )
        ORDER BY c.ordinal_position
      ) AS cols
    FROM information_schema.columns c
    JOIN schemas s USING (table_catalog, table_schema)
    GROUP BY c.table_catalog, c.table_schema, c.table_name, s.path
  ),
  uniques AS (
    SELECT
      database_name AS table_catalog,
      schema_name AS table_schema,
      table_name,
      list(constraint_column_names
        ORDER BY array_to_string(constraint_column_names, ',')) AS ucs
    FROM duckdb_constraints()
    WHERE constraint_type IN ('UNIQUE', 'PRIMARY KEY')
    GROUP BY ALL
  ),
  -- Each table's primary key: the columns it covers.
  keys AS (
    SELECT
      database_name AS table_catalog,
      schema_name AS table_schema,
      table_name,
      constraint_column_names AS pk
    FROM duckdb_constraints()
    WHERE constraint_type = 'PRIMARY KEY'
  ),
  -- The column each table with a single-column primary key is keyed by: what a link points at.
  primary_keys AS (
    SELECT table_catalog, table_schema, table_name, pk[1] AS column_name
    FROM keys
    WHERE len(pk) = 1
  ),
  -- Each declared relationship whose column and target are there, with both ends' schema paths.
  links AS (
    SELECT
      r.table_name AS from_table,
      r.column_name AS from_column,
      fs.path AS from_path,
      r.target_table_name AS to_table,
      pk.column_name AS to_column,
      ts.path AS to_path,
      c.ordinal_position
    FROM metadata.relationship r
    JOIN information_schema.columns c
      ON c.table_catalog = current_database()
      AND c.table_schema = r.schema_name
      AND c.table_name = r.table_name
      AND c.column_name = r.column_name
    JOIN schemas fs
      ON fs.table_catalog = current_database() AND fs.table_schema = r.schema_name
    JOIN primary_keys pk
      ON pk.table_catalog = current_database()
      AND pk.table_schema = r.target_schema_name
      AND pk.table_name = r.target_table_name
    JOIN schemas ts
      ON ts.table_catalog = current_database() AND ts.table_schema = r.target_schema_name
  )
SELECT (json_object(
  'tables', COALESCE((
    SELECT to_json(list(
      CASE
        WHEN len(t.path) = 0 THEN json_object(
          'name', t.table_name,
          'columns', t.cols,
          'unique_constraints', COALESCE(u.ucs, []),
          'primary_key', COALESCE(k.pk, [])
        )
        ELSE json_object(
          'name', t.table_name,
          'schema', t.path,
          'columns', t.cols,
          'unique_constraints', COALESCE(u.ucs, []),
          'primary_key', COALESCE(k.pk, [])
        )
      END
      ORDER BY len(t.path) > 0, t.path, t.table_name
    ))
    FROM tables t
    LEFT JOIN uniques u USING (table_catalog, table_schema, table_name)
    LEFT JOIN keys k USING (table_catalog, table_schema, table_name)
  ), '[]'),
  'links', COALESCE((
    SELECT to_json(list(
      json_object(
        'from', CASE
          WHEN len(l.from_path) = 0 THEN json_object('table', l.from_table, 'column', l.from_column)
          ELSE json_object('table', l.from_table, 'schema', l.from_path, 'column', l.from_column)
        END,
        'to', CASE
          WHEN len(l.to_path) = 0 THEN json_object('table', l.to_table, 'column', l.to_column)
          ELSE json_object('table', l.to_table, 'schema', l.to_path, 'column', l.to_column)
        END,
        'unique', false
      )
      ORDER BY len(l.from_path) > 0, l.from_path, l.from_table, l.ordinal_position, l.to_path,
        l.to_table
    ))
    FROM links l
  ), '[]')
))::VARCHAR AS schema;`;

/** The subset of the introspection document the app reads. */
interface RawColumn {
  name: string;
  type?: string;
  nullable?: boolean;
  default?: string | null;
}
interface RawTable {
  name: string;
  /** The schema's path, outermost first. Absent for the current schema. */
  schema?: string[];
  columns: RawColumn[];
  unique_constraints?: string[][];
  primary_key?: string[];
}
interface RawLinkEnd {
  table: string;
  /** The schema's path, outermost first. Absent for the current schema. */
  schema?: string[];
  column: string;
}
interface RawLink {
  from: RawLinkEnd;
  to: RawLinkEnd;
}

/** One introspected column. */
export interface SchemaColumn {
  name: string;
  type: string | undefined;
  nullable: boolean;
  /** The column's default, as the SQL expression the catalog keeps (`0`,
   * `'querydown'`, `now()`). Absent for a column with none. */
  default?: string;
  /** The table this column links to (a row of `metadata.relationship`), named
   * as the app names tables: the column holds the primary key of a record
   * there. Absent for a column that links nowhere. */
  link?: string;
}

/** One introspected table: its columns and its UNIQUE / PRIMARY KEY constraints
 * (each a list of column names). Ports `introspection::Table`. */
export interface SchemaTable {
  /** As the app names it: by its schema outside the current one
   * (`qualifiedTableName`). */
  name: string;
  columns: SchemaColumn[];
  /** Every UNIQUE and PRIMARY KEY constraint, the key among them. */
  uniqueConstraints: string[][];
  /** The columns of the table's PRIMARY KEY: which of `uniqueConstraints` is
   * the key. Absent, or empty, for a table without one. */
  primaryKeyColumns?: string[];
}

// ── Naming tables across schemas ────────────────────────────────────────────

/** The schema the app's own tables are in: the one a table is named in alone. */
export const CURRENT_SCHEMA = "main";

/** How the app names a table: alone in the current schema (`track`), and by its
 * schema in another (`/lastfm/scrobble`), just as Querydown writes it after the
 * `#`. Whatever keeps a table by name keeps it so: a query's base, a preset's,
 * each table's customizations in the app store, the Data structure page's item
 * ids. */
export function qualifiedTableName(schema: string, table: string): string {
  return schema === CURRENT_SCHEMA ? table : `/${schema}/${table}`;
}

/** A table's name, as {@link qualifiedTableName} gives it, split back into its
 * schema and the table's own name. */
export function splitTableName(name: string): {
  schema: string;
  table: string;
} {
  if (!name.startsWith("/")) return { schema: CURRENT_SCHEMA, table: name };
  const slash = name.indexOf("/", 1);
  if (slash === -1) return { schema: CURRENT_SCHEMA, table: name };
  return { schema: name.slice(1, slash), table: name.slice(slash + 1) };
}

/** Whether a table's name names one in the current schema: one of the app's
 * own, whose records the record editor edits. */
export const isCurrentSchemaTable = (name: string): boolean =>
  splitTableName(name).schema === CURRENT_SCHEMA;

/** A table's own name, without its schema: what a list of tables shows under
 * its schema's heading. */
export const tableLabel = (name: string): string => splitTableName(name).table;

/** A table's name as the compiler takes a base table: alone in the current
 * schema, as its schema and name in another. */
export function querydownTableName(name: string): string | string[] {
  const { schema, table } = splitTableName(name);
  return schema === CURRENT_SCHEMA ? table : [schema, table];
}

/** A table's name split for the wire: the shape every `metadata.*` row and
 * call names a table with. */
export function tableRef(name: string): {
  schemaName: string;
  tableName: string;
} {
  const { schema, table } = splitTableName(name);
  return { schemaName: schema, tableName: table };
}

/** A table's name split for a DML operation: the table alone in the current
 * schema, with its `schema` in another, which the backend writes it in. */
export function dmlTable(name: string): { schema?: string; table: string } {
  const { schema, table } = splitTableName(name);
  return schema === CURRENT_SCHEMA ? { table } : { schema, table };
}

/** The name of the table a `metadata.*` row is about. */
export const rowTable = (row: {
  schemaName: string;
  tableName: string;
}): string => qualifiedTableName(row.schemaName, row.tableName);

// ── Parsing ─────────────────────────────────────────────────────────────────

/** The raw tables and links of an introspection document, or none for one
 * without them (the introspection SQL always gives both; this just keeps a
 * malformed payload from throwing on the results path). */
function rawDocument(json: string): { tables: RawTable[]; links: RawLink[] } {
  let root: Record<string, unknown>;
  try {
    root = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return { tables: [], links: [] };
  }
  const tables = root["tables"];
  const links = root["links"];
  return {
    tables: Array.isArray(tables) ? (tables as RawTable[]) : [],
    links: Array.isArray(links) ? (links as RawLink[]) : [],
  };
}

/** How the app names a table at a path: alone in the current schema, by its
 * schema in another of the database. `undefined` in another database's. */
function appTableName(
  schema: readonly string[] | undefined,
  table: string,
): string | undefined {
  if (schema === undefined || schema.length === 0) return table;
  return schema.length === 1 ? qualifiedTableName(schema[0], table) : undefined;
}

/** The tables of an introspection document the app names, each with its name,
 * and its columns with the tables they link to. */
function namedTables(json: string): { raw: RawTable; table: SchemaTable }[] {
  const { tables, links } = rawDocument(json);
  const key = (table: string | undefined, column: string) =>
    JSON.stringify([table, column]);
  const targets = new Map<string, string>();
  for (const { from, to } of links) {
    const target = appTableName(to.schema, to.table);
    const fromKey = key(appTableName(from.schema, from.table), from.column);
    if (target !== undefined && !targets.has(fromKey)) {
      targets.set(fromKey, target);
    }
  }
  return tables.flatMap((raw) => {
    const name = appTableName(raw.schema, raw.name);
    if (name === undefined) return [];
    const table: SchemaTable = {
      name,
      columns: (raw.columns ?? []).map((c) => {
        const link = targets.get(key(name, c.name));
        return {
          name: c.name,
          type: c.type,
          nullable: c.nullable ?? true,
          ...(c.default == null ? {} : { default: c.default }),
          ...(link === undefined ? {} : { link }),
        };
      }),
      uniqueConstraints: raw.unique_constraints ?? [],
      ...(raw.primary_key && raw.primary_key.length > 0
        ? { primaryKeyColumns: raw.primary_key }
        : {}),
    };
    return [{ raw, table }];
  });
}

/** Parses an introspection JSON document into the tables of its current schema:
 * the app's own, the ones it names alone and edits records of. The other
 * schemas' tables are left out, so a table of the same name in one of them is
 * never mistaken for an app table. */
export function parseSchemaTables(json: string): SchemaTable[] {
  return namedTables(json)
    .filter(({ raw }) => (raw.schema ?? []).length === 0)
    .map(({ table }) => table);
}

/** The tables of the database's other schemas (`metadata`, `settings`, the
 * user's own), each named by its schema (`/lastfm/scrobble`), in schema then
 * table order. What a query can be based on, and the Data structure page
 * lists, beside the current schema's. A table of another attached database is
 * left to the compiler. */
export function parseOtherSchemaTables(json: string): SchemaTable[] {
  return namedTables(json)
    .filter(({ raw }) => raw.schema?.length === 1)
    .map(({ table }) => table);
}

/** Every table of an introspection document the app lists, as the app store
 * keeps them: the current schema's (`tables`), the other schemas'
 * (`otherTables`), and both together, the current schema's first
 * (`allTables`) — what a query can be based on, and what the app's
 * definitions are generated for. */
export function readSchemaTables(json: string): {
  tables: SchemaTable[];
  otherTables: SchemaTable[];
  allTables: SchemaTable[];
} {
  const tables = parseSchemaTables(json);
  const otherTables = parseOtherSchemaTables(json);
  return { tables, otherTables, allTables: [...tables, ...otherTables] };
}

/** The column that identifies a single record in `table`: its PRIMARY KEY's,
 * when that's one column. A table that declares no primary key goes by
 * RadioCrate's convention instead: a non-null, single-column UNIQUE constraint,
 * preferring one named `id` when a table has several. `undefined` for a table
 * keyed by a composite constraint (e.g. `credit (track, artist)`) — whatever
 * other unique columns it has, so a unique column the user adds to one of the
 * app's tables never changes what its records are told apart by. */
export function primaryKey(table: SchemaTable): string | undefined {
  const declared = table.primaryKeyColumns;
  if (declared !== undefined && declared.length > 0) {
    return declared.length === 1 ? declared[0] : undefined;
  }
  const singles = table.uniqueConstraints
    .filter((cols) => cols.length === 1)
    .map((cols) => cols[0])
    .filter((name) =>
      table.columns.some((c) => c.name === name && !c.nullable),
    );
  return singles.find((name) => name === "id") ?? singles[0];
}

/** The columns that identify one record in `table`: its primary key's (e.g. the
 * composite `(track, artist)` of `credit`), and for a table that declares none,
 * the single column {@link primaryKey} settles on, or else its first unique
 * constraint. Empty when the table has no unique constraint at all — such a
 * table has no editable record identity. */
export function identifyingColumns(table: SchemaTable): string[] {
  const declared = table.primaryKeyColumns;
  if (declared !== undefined && declared.length > 0) return declared;
  const pk = primaryKey(table);
  if (pk !== undefined) return [pk];
  return table.uniqueConstraints[0] ?? [];
}

/** A declared link: `fromTable.fromColumn` holds the primary key of a record
 * of `toTable`. What the record editor reads to decide which of a table's
 * columns are scalar linked record fields, and which *other* tables reference
 * it (its multi-record fields). */
export interface SchemaLink {
  fromTable: string;
  fromColumn: string;
  toTable: string;
}

/** Every link among `tables` (every schema's, as the record editor has them),
 * in table then column order. A link to a table that isn't among them is left
 * out. */
export function schemaLinks(tables: readonly SchemaTable[]): SchemaLink[] {
  const tableNames = new Set(tables.map((t) => t.name));
  const links: SchemaLink[] = [];
  for (const table of tables) {
    for (const column of table.columns) {
      if (column.link === undefined || !tableNames.has(column.link)) continue;
      links.push({
        fromTable: table.name,
        fromColumn: column.name,
        toTable: column.link,
      });
    }
  }
  return links;
}

/** A declared relationship, with the column it leads to: `fromTable.fromColumn`
 * holds the value of `toTable.toColumn`, that table's primary key. Both tables
 * are named as the app names them, in whatever schema they are. */
export interface SchemaRelationship {
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
}

/** Every relationship an introspection document declares, across all the
 * database's schemas, in the document's order. One with an end in another
 * attached database, which the app has no name for, is left out. What deleting
 * a record follows, in both directions (`record/deletePlan.ts`); the record
 * editor reads the same links off its tables' columns ({@link schemaLinks}). */
export function parseRelationships(json: string): SchemaRelationship[] {
  return rawDocument(json).links.flatMap(({ from, to }) => {
    const fromTable = appTableName(from.schema, from.table);
    const toTable = appTableName(to.schema, to.table);
    if (fromTable === undefined || toTable === undefined) return [];
    return [
      { fromTable, fromColumn: from.column, toTable, toColumn: to.column },
    ];
  });
}

/** The columns of `table` that link to another of `tables` — each holding the
 * primary key of a record there. */
export function linkColumns(
  tables: readonly SchemaTable[],
  table: string,
): Set<string> {
  return new Set(
    schemaLinks(tables)
      .filter((link) => link.fromTable === table)
      .map((link) => link.fromColumn),
  );
}
