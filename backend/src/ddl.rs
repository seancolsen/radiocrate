//! The `ddl` RPC method: changes to the database's structure, asked for from the Data structure
//! page and the record editor.
//!
//! A request carries an ordered list of [`DdlOperation`]s, all run in one transaction (see
//! [`crate::server::AppState::write_mut`]): tables made, renamed and dropped; columns added,
//! renamed, altered and dropped; primary keys and unique constraints added and dropped; and links
//! declared (a row of `metadata.relationship`, which stands in for a foreign key here).
//!
//! # What's locked
//!
//! The user's own tables and columns are theirs to change. The app's own are locked
//! ([`api_schema::locked`]), and every operation is checked against that list before it runs:
//!
//! * a locked table isn't renamed or dropped, but takes new columns like any other;
//! * a locked column isn't renamed, altered or dropped, nor is the link it declares changed;
//! * a constraint that covers a locked column is neither added nor dropped, and neither is the
//!   primary key of a locked table;
//! * a column the user adds to a locked table has to leave the app's own inserts working, which
//!   name the columns they know and no others: it's either nullable or has a default.
//!
//! This is a guard against mistakes, not a security boundary: `POST /api/query` runs whatever SQL
//! it's sent, and so does a `DuckDB` client. Whatever those make that isn't on the list is the
//! user's, and can be changed here like anything made here.
//!
//! # What `DuckDB` can't alter
//!
//! `DuckDB` drops no constraint, drops no column that a unique constraint covers or that sits
//! before a keyed one, and changes the type of no keyed column. Those go by way of
//! [`rebuild`] instead: the table is made anew as it should be, its rows copied over, and the new
//! one given the old one's name. It also alters no table an index was made on (`CREATE INDEX`,
//! as opposed to a constraint's own), so those indexes are dropped around a change and made
//! again after it ([`with_indexes_aside`]) — or, for dropping a column or changing its type,
//! which a dropped index still stands in the way of until its transaction commits, the table is
//! made anew.
//!
//! # What follows a rename or a drop
//!
//! The app's records about a table or a column name it: its relationships, its field and table
//! settings, its computed columns, custom comparisons, contextual queries and presets. A rename
//! carries them along and a drop takes them with it (but for presets, which the Data structure
//! page still lists for a table that's gone), in the same transaction.
//!
//! Querydown that names what changed (in a saved query or playlist, a preset, a computed column
//! or custom comparison, a table's or a field's settings, a contextual query, the prelude) isn't
//! parsed here. The frontend rewrites it, and the request carries its rewrites
//! ([`DdlRewrite`], in [`rewrite`]), along with any record the user chose to delete because the
//! change breaks it. They're made first, in the same transaction, each naming its record as it
//! is before the operations, which then carry it along like any other record. So a request that
//! fails leaves the Querydown as it was too.
//!
//! Renaming and deleting a computed column or a custom comparison are operations here as well,
//! for the same reason: the Querydown that names one is rewritten in the same transaction. They
//! change the app's records and not the catalog, so they aren't checked against the locks (the
//! frontend keeps the app's built-in ones from being renamed or deleted).

use std::collections::BTreeSet;

use api_schema::{ConstraintKind, DdlOperation, DdlParams, DdlRewrite, LinkTarget, Topic, locked};
use duckdb::{Connection, OptionalExt};
use serde_json::Value;

use crate::dml::quote_ident;
use crate::server::AppState;

/// The schema the app names its tables in alone (`track`), where another schema's go by it
/// (`/app/playlist_track`, see [`TableId::app_name`]): how `metadata.field`'s `multi_link` and a
/// preset's `base_table` name a table. `metadata.contextual_query` names a table alone, so its
/// queries are on this schema's tables only.
const CURRENT_SCHEMA: &str = "main";

/// Handles a `ddl` RPC request: every operation in one transaction, or none of them.
pub(crate) fn handle(
    state: &AppState,
    origin: Option<&str>,
    params: Value,
) -> Result<Value, String> {
    let params: DdlParams =
        serde_json::from_value(params).map_err(|e| format!("invalid params: {e}"))?;
    let topics = topics_of(&params);
    state.write_mut(origin, &topics, |conn| {
        run(conn, &params.rewrites, &params.operations)
    })?;
    Ok(Value::Null)
}

/// The topics a request changes, each once. An operation on the catalog changes the schema; a
/// rename or a drop also rewrites the app's records about what it renames or drops. Renaming or
/// deleting a computed column or a custom comparison changes only the app's records, and each
/// rewrite the records it writes.
fn topics_of(params: &DdlParams) -> Vec<Topic> {
    let mut topics: BTreeSet<Topic> = params
        .rewrites
        .iter()
        .flat_map(rewrite::topics_of)
        .copied()
        .collect();
    for operation in &params.operations {
        match operation {
            DdlOperation::RenameComputedColumn { .. } | DdlOperation::DropComputedColumn { .. } => {
                topics.extend([Topic::ComputedColumns, Topic::FieldMetadata]);
                continue;
            }
            DdlOperation::RenameCustomComparison { .. }
            | DdlOperation::DropCustomComparison { .. } => {
                topics.insert(Topic::CustomComparisons);
                continue;
            }
            _ => {}
        }
        topics.insert(Topic::Schema);
        match operation {
            DdlOperation::RenameTable { .. } => {
                topics.extend(TABLE_RECORD_TOPICS);
                topics.insert(Topic::Presets);
            }
            DdlOperation::DropTable { .. } => topics.extend(TABLE_RECORD_TOPICS),
            DdlOperation::RenameColumn { .. }
            | DdlOperation::DropColumn { .. }
            | DdlOperation::SetColumnLink { .. } => {
                topics.insert(Topic::FieldMetadata);
            }
            _ => {}
        }
    }
    topics.into_iter().collect()
}

/// The topics of the records that name a table, but for its presets.
const TABLE_RECORD_TOPICS: [Topic; 5] = [
    Topic::FieldMetadata,
    Topic::TableSettings,
    Topic::ComputedColumns,
    Topic::CustomComparisons,
    Topic::ContextualQueries,
];

/// Makes the rewrites, then the operations, in one transaction.
fn run(
    conn: &mut Connection,
    rewrites: &[DdlRewrite],
    operations: &[DdlOperation],
) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for each in rewrites {
        rewrite::apply(&tx, each)?;
    }
    for operation in operations {
        apply(&tx, operation)?;
    }
    tx.commit().map_err(|e| e.to_string())
}

/// That a write found its one record: `Ok` for one, the error `missing` names for none.
fn found_one(changed: usize, missing: impl FnOnce() -> String) -> Result<(), String> {
    if changed == 0 { Err(missing()) } else { Ok(()) }
}

// ---------------------------------------------------------------------------
// The catalog
// ---------------------------------------------------------------------------

/// A table, by schema and name.
#[derive(Clone, Copy)]
struct TableId<'a> {
    schema: &'a str,
    name: &'a str,
}

impl TableId<'_> {
    /// The table as SQL names it, quoted.
    fn sql(&self) -> String {
        format!("{}.{}", quote_ident(self.schema), quote_ident(self.name))
    }

    fn is_locked(&self) -> bool {
        locked::is_table_locked(self.schema, self.name)
    }

    fn is_column_locked(&self, column: &str) -> bool {
        locked::is_column_locked(self.schema, self.name, column)
    }

    /// The table as the app names it, in a preset's `base_table` and a `multi_link` field's
    /// `related_table_name`: alone in `main`, by its schema in another (the frontend's
    /// `qualifiedTableName`).
    fn app_name(&self) -> String {
        if self.schema == CURRENT_SCHEMA {
            self.name.to_string()
        } else {
            format!("/{}/{}", self.schema, self.name)
        }
    }
}

/// The table as a message names it: `app.playlist_track`, or `track` alone.
impl std::fmt::Display for TableId<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.schema != CURRENT_SCHEMA {
            write!(f, "{}.", self.schema)?;
        }
        f.write_str(self.name)
    }
}

/// One column, as the catalog has it.
#[derive(Debug, Clone)]
struct ColumnDef {
    name: String,
    /// Its type, spelled as SQL takes it back.
    data_type: String,
    /// Its default, as a SQL expression.
    default: Option<String>,
    not_null: bool,
    /// What a generated column computes.
    generated: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ConstraintType {
    PrimaryKey,
    Unique,
    Check,
    ForeignKey,
}

/// One constraint on a table, but for its columns' `NOT NULL`s.
#[derive(Debug, Clone)]
struct ConstraintDef {
    kind: ConstraintType,
    /// The columns it covers. For a check, the ones its expression reads.
    columns: Vec<String>,
    /// The constraint as SQL spells it within `CREATE TABLE`.
    text: String,
}

impl ConstraintDef {
    fn covers(&self, column: &str) -> bool {
        self.columns.iter().any(|c| c == column)
    }

    /// Whether an index keeps it, which is what stops `DuckDB` altering the columns it covers.
    fn is_key(&self) -> bool {
        matches!(
            self.kind,
            ConstraintType::PrimaryKey | ConstraintType::Unique
        )
    }
}

/// An index made on a table with `CREATE INDEX`.
#[derive(Debug, Clone)]
struct IndexDef {
    name: String,
    /// The statement that makes it.
    sql: String,
}

/// A table as the catalog has it: enough to alter it, and to make it again.
#[derive(Debug, Clone)]
struct TableDef {
    columns: Vec<ColumnDef>,
    constraints: Vec<ConstraintDef>,
    indexes: Vec<IndexDef>,
}

impl TableDef {
    fn column(&self, name: &str) -> Option<&ColumnDef> {
        self.columns.iter().find(|c| c.name == name)
    }

    /// The table's primary key, if it has one.
    fn primary_key(&self) -> Option<&ConstraintDef> {
        self.constraints
            .iter()
            .find(|c| c.kind == ConstraintType::PrimaryKey)
    }

    /// The column a link to the table holds: its primary key, when that's one column.
    fn key_column(&self) -> Option<&ColumnDef> {
        match self.primary_key()?.columns.as_slice() {
            [column] => self.column(column),
            _ => None,
        }
    }
}

fn exec(tx: &Connection, sql: &str) -> Result<(), String> {
    tx.execute(sql, []).map(|_| ()).map_err(|e| e.to_string())
}

/// Reads a table from the catalog, or fails if the database has no such table.
fn read_table(tx: &Connection, table: TableId<'_>) -> Result<TableDef, String> {
    let scope = "database_name = current_database() AND schema_name = ? AND table_name = ?";
    let exists: bool = tx
        .query_row(
            &format!("SELECT count(*) > 0 FROM duckdb_tables() WHERE {scope}"),
            [table.schema, table.name],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !exists {
        return Err(format!("There's no table {table}."));
    }

    let mut stmt = tx
        .prepare(&format!(
            "SELECT column_name, data_type, column_default, is_nullable, \
             coalesce(is_generated, false), generation_expression \
             FROM duckdb_columns() WHERE {scope} ORDER BY column_index"
        ))
        .map_err(|e| e.to_string())?;
    let columns = stmt
        .query_map([table.schema, table.name], |row| {
            let generated: bool = row.get(4)?;
            let default: Option<String> = row.get(2)?;
            let expression: Option<String> = row.get(5)?;
            Ok(ColumnDef {
                name: row.get(0)?,
                data_type: row.get(1)?,
                default: if generated { None } else { default.clone() },
                not_null: !row.get::<_, bool>(3)?,
                generated: generated.then(|| expression.or(default).unwrap_or_default()),
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut stmt = tx
        .prepare(&format!(
            "SELECT constraint_type, to_json(constraint_column_names)::varchar, constraint_text \
             FROM duckdb_constraints() WHERE {scope} AND constraint_type <> 'NOT NULL' \
             ORDER BY constraint_index"
        ))
        .map_err(|e| e.to_string())?;
    let constraints = stmt
        .query_map([table.schema, table.name], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|(kind, columns, text)| {
            let kind = match kind.as_str() {
                "PRIMARY KEY" => ConstraintType::PrimaryKey,
                "UNIQUE" => ConstraintType::Unique,
                "CHECK" => ConstraintType::Check,
                "FOREIGN KEY" => ConstraintType::ForeignKey,
                other => return Err(format!("{table} has a {other} constraint")),
            };
            let columns: Vec<String> = serde_json::from_str(&columns).map_err(|e| e.to_string())?;
            Ok(ConstraintDef {
                kind,
                columns,
                text,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;

    let mut stmt = tx
        .prepare(&format!(
            "SELECT index_name, sql FROM duckdb_indexes() WHERE {scope} ORDER BY index_name"
        ))
        .map_err(|e| e.to_string())?;
    let indexes = stmt
        .query_map([table.schema, table.name], |row| {
            Ok(IndexDef {
                name: row.get(0)?,
                sql: row.get(1)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    Ok(TableDef {
        columns,
        constraints,
        indexes,
    })
}

/// Reads a table and one of its columns, or fails if either isn't there.
fn read_column(
    tx: &Connection,
    table: TableId<'_>,
    column: &str,
) -> Result<(TableDef, ColumnDef), String> {
    let def = read_table(tx, table)?;
    let found = def
        .column(column)
        .cloned()
        .ok_or_else(|| format!("{table} has no column {column}."))?;
    Ok((def, found))
}

/// How many rows of `table` satisfy `condition`.
fn count_rows(tx: &Connection, table: TableId<'_>, condition: &str) -> Result<i64, String> {
    tx.query_row(
        &format!("SELECT count(*) FROM {} WHERE {condition}", table.sql()),
        [],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

/// A name for a new table or column: one a query can say, which is Querydown's unquoted
/// identifier (the frontend's `legalIdentifier`). The app turns what's typed into one before it
/// asks, so this only ever refuses a request made some other way.
fn check_name(name: &str, what: &str) -> Result<(), String> {
    let mut chars = name.chars();
    let legal = chars
        .next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && chars.all(|c| c.is_ascii_alphanumeric() || c == '_');
    if legal {
        Ok(())
    } else {
        Err(format!(
            "\"{name}\" can't be the name of a {what}: a name starts with a letter or an \
             underscore, and holds only letters, digits and underscores."
        ))
    }
}

/// A type as the user wrote it, checked and spelled the way the catalog spells it: `text` is
/// `VARCHAR`, and a type that doesn't exist is refused before anything is altered. What comes back
/// is `DuckDB`'s own spelling, so it's that, and never what was typed, that goes into a statement.
fn canonical_type(tx: &Connection, typed: &str) -> Result<String, String> {
    let typed = typed.trim();
    if typed.is_empty() {
        return Err("A column needs a type.".to_string());
    }
    tx.query_row(
        &format!("SELECT typeof(CAST(NULL AS {typed}))"),
        [],
        |row| row.get::<_, String>(0),
    )
    .map_err(|_| format!("\"{typed}\" isn't a type DuckDB has."))
}

/// A default as the user wrote it: a SQL expression, which is what a statement takes.
fn default_expression(typed: Option<&str>) -> Result<Option<&str>, String> {
    let Some(typed) = typed.map(str::trim).filter(|d| !d.is_empty()) else {
        return Ok(None);
    };
    // One statement is prepared at a time, so nothing after a `;` would run; this says so before
    // the statement is refused for it.
    if typed.contains(';') && !typed.contains('\'') {
        return Err("A default is one expression, with no \";\".".to_string());
    }
    Ok(Some(typed))
}

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

/// The table an operation is about.
fn table_of(operation: &DdlOperation) -> TableId<'_> {
    match operation {
        DdlOperation::CreateTable {
            schema_name,
            table_name,
        }
        | DdlOperation::RenameTable {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::DropTable {
            schema_name,
            table_name,
        }
        | DdlOperation::AddColumn {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::RenameColumn {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::DropColumn {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::SetColumnType {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::SetColumnNotNull {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::SetColumnDefault {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::SetColumnLink {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::AddConstraint {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::DropConstraint {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::RenameComputedColumn {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::DropComputedColumn {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::RenameCustomComparison {
            schema_name,
            table_name,
            ..
        }
        | DdlOperation::DropCustomComparison {
            schema_name,
            table_name,
            ..
        } => TableId {
            schema: schema_name,
            name: table_name,
        },
    }
}

/// Checks one operation against the locks, and makes its change.
fn apply(tx: &Connection, operation: &DdlOperation) -> Result<(), String> {
    let table = table_of(operation);
    match operation {
        DdlOperation::CreateTable { .. } => create_table(tx, table),
        DdlOperation::RenameTable { new_name, .. } => rename_table(tx, table, new_name),
        DdlOperation::DropTable { .. } => drop_table(tx, table),
        DdlOperation::AddColumn {
            column_name,
            data_type,
            not_null,
            default,
            link,
            ..
        } => add_column(
            tx,
            table,
            column_name,
            data_type.as_deref(),
            *not_null,
            default.as_deref(),
            link.as_ref(),
        ),
        DdlOperation::RenameColumn {
            column_name,
            new_name,
            ..
        } => rename_column(tx, table, column_name, new_name),
        DdlOperation::DropColumn { column_name, .. } => drop_column(tx, table, column_name),
        DdlOperation::SetColumnType {
            column_name,
            data_type,
            ..
        } => set_column_type(tx, table, column_name, data_type),
        DdlOperation::SetColumnNotNull {
            column_name,
            not_null,
            ..
        } => set_column_not_null(tx, table, column_name, *not_null),
        DdlOperation::SetColumnDefault {
            column_name,
            default,
            ..
        } => set_column_default(tx, table, column_name, default.as_deref()),
        DdlOperation::SetColumnLink {
            column_name, link, ..
        } => set_column_link(tx, table, column_name, link.as_ref()),
        DdlOperation::AddConstraint { kind, columns, .. } => {
            add_constraint(tx, table, *kind, columns)
        }
        DdlOperation::DropConstraint { kind, columns, .. } => {
            drop_constraint(tx, table, *kind, columns)
        }
        DdlOperation::RenameComputedColumn { name, new_name, .. } => found_one(
            crate::rpc::rename_computed_column(tx, table.schema, table.name, name, new_name)
                .map_err(|e| {
                    taken(&e, || {
                        format!("{table} has a computed column {new_name} already.")
                    })
                })?,
            || format!("{table} has no computed column {name}."),
        ),
        DdlOperation::DropComputedColumn { name, .. } => found_one(
            crate::rpc::delete_computed_column(tx, table.schema, table.name, name)?,
            || format!("{table} has no computed column {name}."),
        ),
        DdlOperation::RenameCustomComparison { name, new_name, .. } => found_one(
            crate::rpc::rename_custom_comparison(tx, table.schema, table.name, name, new_name)
                .map_err(|e| {
                    taken(&e, || {
                        format!("{table} has a custom comparison {new_name} already.")
                    })
                })?,
            || format!("{table} has no custom comparison {name}."),
        ),
        DdlOperation::DropCustomComparison { name, .. } => found_one(
            crate::rpc::delete_custom_comparison(tx, table.schema, table.name, name)?,
            || format!("{table} has no custom comparison {name}."),
        ),
    }
}

/// `DuckDB`'s refusal of a key that's taken, in the app's words; any other error as it is.
fn taken(error: &str, message: impl FnOnce() -> String) -> String {
    if error.contains("Duplicate key") || error.contains("duplicate key") {
        message()
    } else {
        error.to_string()
    }
}

/// Why a locked table can't be changed.
fn table_locked(table: TableId<'_>) -> String {
    format!("RadioCrate relies on the table {table}, so it can't be renamed or deleted.")
}

/// Why a locked column can't be changed.
fn column_locked(table: TableId<'_>, column: &str) -> String {
    format!("RadioCrate relies on the column {column} of {table}, so it can't be changed.")
}

fn require_unlocked_column(table: TableId<'_>, column: &str) -> Result<(), String> {
    if table.is_column_locked(column) {
        Err(column_locked(table, column))
    } else {
        Ok(())
    }
}

/// A new table starts with what every one of the app's own has: an `id` to tell its records apart
/// by, which the record editor needs to edit them. The default fills it for a writer that doesn't
/// (a `DuckDB` client; the `dml` method makes ids itself).
fn create_table(tx: &Connection, table: TableId<'_>) -> Result<(), String> {
    check_name(table.name, "table")?;
    let schema_exists: bool = tx
        .query_row(
            "SELECT count(*) > 0 FROM duckdb_schemas() \
             WHERE database_name = current_database() AND schema_name = ?",
            [table.schema],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !schema_exists {
        return Err(format!("There's no schema {}.", table.schema));
    }
    exec(
        tx,
        &format!(
            "CREATE TABLE {} (id UUID PRIMARY KEY DEFAULT uuid())",
            table.sql()
        ),
    )
    .map_err(|e| already_exists(&e, || format!("There's a table {table} already.")))
}

/// `DuckDB`'s refusal of a name that's taken, in the app's words; any other error as it is.
fn already_exists(error: &str, message: impl FnOnce() -> String) -> String {
    if error.contains("already exists") {
        message()
    } else {
        error.to_string()
    }
}

fn rename_table(tx: &Connection, table: TableId<'_>, new_name: &str) -> Result<(), String> {
    if table.is_locked() {
        return Err(table_locked(table));
    }
    check_name(new_name, "table")?;
    let def = read_table(tx, table)?;
    if new_name == table.name {
        return Ok(());
    }
    // An index names its table in the statement that makes it, so it can't simply be put back
    // under the new name.
    if let Some(index) = def.indexes.first() {
        return Err(format!(
            "{table} has an index ({}), which has to be dropped before the table can be renamed.",
            index.name
        ));
    }
    let renamed = TableId {
        schema: table.schema,
        name: new_name,
    };
    exec(
        tx,
        &format!(
            "ALTER TABLE {} RENAME TO {}",
            table.sql(),
            quote_ident(new_name)
        ),
    )
    .map_err(|e| already_exists(&e, || format!("There's a table {renamed} already.")))?;

    let names = duckdb::params![new_name, table.schema, table.name];
    for sql in [
        "UPDATE metadata.relationship SET table_name = ? \
         WHERE schema_name = ? AND table_name = ?",
        "UPDATE metadata.relationship SET target_table_name = ? \
         WHERE target_schema_name = ? AND target_table_name = ?",
        "UPDATE metadata.\"table\" SET table_name = ? WHERE schema_name = ? AND table_name = ?",
        "UPDATE metadata.field SET table_name = ? WHERE schema_name = ? AND table_name = ?",
        "UPDATE metadata.computed_column SET table_name = ? \
         WHERE schema_name = ? AND table_name = ?",
        "UPDATE metadata.custom_comparison SET table_name = ? \
         WHERE schema_name = ? AND table_name = ?",
    ] {
        tx.execute(sql, names).map_err(|e| e.to_string())?;
    }
    // The fields that list its records, in the forms of the tables it links to, in any schema.
    tx.execute(
        "UPDATE metadata.field SET field = union_value(multi_link := { \
           'related_table_name': ?, \
           'fk_column_name': union_extract(field, 'multi_link').fk_column_name }) \
         WHERE union_tag(field) = 'multi_link' \
           AND union_extract(field, 'multi_link').related_table_name = ?",
        [renamed.app_name(), table.app_name()],
    )
    .map_err(|e| e.to_string())?;
    if table.schema == CURRENT_SCHEMA {
        tx.execute(
            "UPDATE metadata.contextual_query SET table_name = ? WHERE table_name = ?",
            [new_name, table.name],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.execute(
        "UPDATE app.preset SET base_table = ? WHERE base_table = ?",
        [renamed.app_name(), table.app_name()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn drop_table(tx: &Connection, table: TableId<'_>) -> Result<(), String> {
    if table.is_locked() {
        return Err(table_locked(table));
    }
    read_table(tx, table)?;
    exec(tx, &format!("DROP TABLE {}", table.sql()))?;

    let names = [table.schema, table.name];
    for sql in [
        "DELETE FROM metadata.relationship WHERE schema_name = ? AND table_name = ?",
        "DELETE FROM metadata.relationship \
         WHERE target_schema_name = ? AND target_table_name = ?",
        "DELETE FROM metadata.\"table\" WHERE schema_name = ? AND table_name = ?",
        "DELETE FROM metadata.field WHERE schema_name = ? AND table_name = ?",
        "DELETE FROM metadata.computed_column WHERE schema_name = ? AND table_name = ?",
        "DELETE FROM metadata.custom_comparison WHERE schema_name = ? AND table_name = ?",
    ] {
        tx.execute(sql, names).map_err(|e| e.to_string())?;
    }
    tx.execute(
        "DELETE FROM metadata.field \
         WHERE union_tag(field) = 'multi_link' \
           AND union_extract(field, 'multi_link').related_table_name = ?",
        [table.app_name()],
    )
    .map_err(|e| e.to_string())?;
    if table.schema == CURRENT_SCHEMA {
        // A contextual query's field goes with the query.
        tx.execute(
            "DELETE FROM metadata.field \
             WHERE union_tag(field) = 'contextual_query' \
               AND union_extract(field, 'contextual_query') IN \
                 (SELECT id FROM metadata.contextual_query WHERE table_name = ?)",
            [table.name],
        )
        .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM metadata.contextual_query WHERE table_name = ?",
            [table.name],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// What a column a link is declared on has to be: the type of the key it holds.
fn link_key(tx: &Connection, target: &LinkTarget) -> Result<ColumnDef, String> {
    let id = TableId {
        schema: &target.schema_name,
        name: &target.table_name,
    };
    read_table(tx, id)?.key_column().cloned().ok_or_else(|| {
        format!(
            "{id} has no single-column primary key for a link to hold, so nothing can link to it."
        )
    })
}

/// What a column of a locked table has to allow: an insert that doesn't mention it, which is
/// every insert the app makes there.
fn require_insertable(
    table: TableId<'_>,
    column: &str,
    not_null: bool,
    has_default: bool,
) -> Result<(), String> {
    if table.is_locked() && not_null && !has_default {
        return Err(format!(
            "RadioCrate adds records to {table} without a value for {column}, so a required \
             column there needs a default."
        ));
    }
    Ok(())
}

fn add_column(
    tx: &Connection,
    table: TableId<'_>,
    column: &str,
    data_type: Option<&str>,
    not_null: bool,
    default: Option<&str>,
    link: Option<&LinkTarget>,
) -> Result<(), String> {
    check_name(column, "column")?;
    let def = read_table(tx, table)?;
    if def
        .columns
        .iter()
        .any(|c| c.name.eq_ignore_ascii_case(column))
    {
        return Err(format!("{table} has a column {column} already."));
    }
    let default = default_expression(default)?;
    require_insertable(table, column, not_null, default.is_some())?;
    let data_type = match (link, data_type) {
        (Some(target), _) => link_key(tx, target)?.data_type,
        (None, Some(typed)) => canonical_type(tx, typed)?,
        (None, None) => return Err("A column needs a type.".to_string()),
    };
    if not_null && default.is_none() && count_rows(tx, table, "true")? > 0 {
        return Err(format!(
            "{table} has records already, so a required column needs a default for them."
        ));
    }

    let mut sql = format!(
        "ALTER TABLE {} ADD COLUMN {} {data_type}",
        table.sql(),
        quote_ident(column)
    );
    if let Some(default) = default {
        sql.push_str(" DEFAULT ");
        sql.push_str(default);
    }
    if not_null {
        sql.push_str(" NOT NULL");
    }
    with_indexes_aside(tx, table, &def, || exec(tx, &sql))?;
    if let Some(target) = link {
        insert_relationship(tx, table, column, target)?;
    }
    Ok(())
}

fn insert_relationship(
    tx: &Connection,
    table: TableId<'_>,
    column: &str,
    target: &LinkTarget,
) -> Result<(), String> {
    tx.execute(
        "INSERT INTO metadata.relationship \
         (schema_name, table_name, column_name, target_schema_name, target_table_name) \
         VALUES (?, ?, ?, ?, ?)",
        [
            table.schema,
            table.name,
            column,
            target.schema_name.as_str(),
            target.table_name.as_str(),
        ],
    )
    .map(|_| ())
    .map_err(|e| e.to_string())
}

/// The condition picking, among the rows of `metadata.field` in every schema, the fields that list
/// the records of one table by one of its columns. Binds the table, by its app name
/// ([`TableId::app_name`]), then the column.
const RELATED_BY_COLUMN: &str = "union_tag(field) = 'multi_link' \
     AND union_extract(field, 'multi_link').related_table_name = ? \
     AND union_extract(field, 'multi_link').fk_column_name = ?";

fn rename_column(
    tx: &Connection,
    table: TableId<'_>,
    column: &str,
    new_name: &str,
) -> Result<(), String> {
    require_unlocked_column(table, column)?;
    check_name(new_name, "column")?;
    let (def, _) = read_column(tx, table, column)?;
    if new_name == column {
        return Ok(());
    }
    if def
        .columns
        .iter()
        .any(|c| c.name != column && c.name.eq_ignore_ascii_case(new_name))
    {
        return Err(format!("{table} has a column {new_name} already."));
    }
    let sql = format!(
        "ALTER TABLE {} RENAME COLUMN {} TO {}",
        table.sql(),
        quote_ident(column),
        quote_ident(new_name)
    );
    with_indexes_aside(tx, table, &def, || exec(tx, &sql))?;

    tx.execute(
        "UPDATE metadata.relationship SET column_name = ? \
         WHERE schema_name = ? AND table_name = ? AND column_name = ?",
        [new_name, table.schema, table.name, column],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE metadata.field SET field = union_value(column_name := ?) \
         WHERE schema_name = ? AND table_name = ? AND union_tag(field) = 'column_name' \
           AND union_extract(field, 'column_name') = ?",
        [new_name, table.schema, table.name, column],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        &format!(
            "UPDATE metadata.field SET field = union_value(multi_link := {{ \
               'related_table_name': union_extract(field, 'multi_link').related_table_name, \
               'fk_column_name': ? }}) \
             WHERE {RELATED_BY_COLUMN}"
        ),
        [new_name, table.app_name().as_str(), column],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Forgets what the app keeps about a column that's going, or that no longer links anywhere: its
/// relationship and the fields that list its table's records by it — and, when the column itself
/// goes (`whole`), its own field's settings.
fn forget_column(
    tx: &Connection,
    table: TableId<'_>,
    column: &str,
    whole: bool,
) -> Result<(), String> {
    tx.execute(
        "DELETE FROM metadata.relationship \
         WHERE schema_name = ? AND table_name = ? AND column_name = ?",
        [table.schema, table.name, column],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        &format!("DELETE FROM metadata.field WHERE {RELATED_BY_COLUMN}"),
        [table.app_name().as_str(), column],
    )
    .map_err(|e| e.to_string())?;
    if whole {
        tx.execute(
            "DELETE FROM metadata.field \
             WHERE schema_name = ? AND table_name = ? AND union_tag(field) = 'column_name' \
               AND union_extract(field, 'column_name') = ?",
            [table.schema, table.name, column],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn drop_column(tx: &Connection, table: TableId<'_>, column: &str) -> Result<(), String> {
    require_unlocked_column(table, column)?;
    let (def, _) = read_column(tx, table, column)?;
    if def.columns.len() == 1 {
        return Err(format!(
            "{column} is the only column {table} has. Delete the table instead."
        ));
    }
    // A unique constraint on the column alone goes with it. Anything wider says something about
    // other columns too, so it's the user's to take away first.
    let mut goes_with_it = Vec::new();
    for (i, constraint) in def.constraints.iter().enumerate() {
        if !constraint.covers(column) {
            continue;
        }
        if constraint.kind == ConstraintType::Unique && constraint.columns.len() == 1 {
            goes_with_it.push(i);
        } else {
            return Err(format!(
                "{column} is part of {} on {table}. Remove that first.",
                describe(constraint)
            ));
        }
    }
    let position = def.columns.iter().position(|c| c.name == column);
    let keyed_after = def.columns.iter().enumerate().any(|(i, c)| {
        Some(i) > position
            && def
                .constraints
                .iter()
                .any(|k| k.is_key() && k.covers(&c.name))
    });
    // An index made on the table stops a column being dropped even once the index has been,
    // until the transaction that dropped it commits: such a table is made anew as well.
    if goes_with_it.is_empty() && !keyed_after && def.indexes.is_empty() {
        exec(
            tx,
            &format!(
                "ALTER TABLE {} DROP COLUMN {}",
                table.sql(),
                quote_ident(column)
            ),
        )?;
    } else {
        let mut next = def.clone();
        next.columns.retain(|c| c.name != column);
        next.constraints = def
            .constraints
            .iter()
            .enumerate()
            .filter(|(i, _)| !goes_with_it.contains(i))
            .map(|(_, c)| c.clone())
            .collect();
        rebuild(tx, table, &def, &next, None)?;
    }
    forget_column(tx, table, column, true)
}

/// A constraint as a message names it: "the primary key (track, artist)".
fn describe(constraint: &ConstraintDef) -> String {
    let columns = constraint.columns.join(", ");
    match constraint.kind {
        ConstraintType::PrimaryKey => format!("the primary key ({columns})"),
        ConstraintType::Unique => format!("the unique constraint ({columns})"),
        ConstraintType::Check => format!("a check constraint ({})", constraint.text),
        ConstraintType::ForeignKey => format!("a foreign key ({})", constraint.text),
    }
}

/// Whether a relationship is declared on a column, and whether any is declared to a table.
fn has_link(tx: &Connection, table: TableId<'_>, column: &str) -> Result<bool, String> {
    tx.query_row(
        "SELECT count(*) > 0 FROM metadata.relationship \
         WHERE schema_name = ? AND table_name = ? AND column_name = ?",
        [table.schema, table.name, column],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

/// A table that links to `table`, if any does: `concert.artist`.
fn linked_from(tx: &Connection, table: TableId<'_>) -> Result<Option<String>, String> {
    tx.query_row(
        "SELECT table_name || '.' || column_name FROM metadata.relationship r \
         WHERE target_schema_name = ? AND target_table_name = ? \
           AND EXISTS (SELECT 1 FROM duckdb_columns() c \
             WHERE c.database_name = current_database() AND c.schema_name = r.schema_name \
               AND c.table_name = r.table_name AND c.column_name = r.column_name) \
         ORDER BY ALL LIMIT 1",
        [table.schema, table.name],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

fn set_column_type(
    tx: &Connection,
    table: TableId<'_>,
    column: &str,
    data_type: &str,
) -> Result<(), String> {
    require_unlocked_column(table, column)?;
    let (def, current) = read_column(tx, table, column)?;
    let data_type = canonical_type(tx, data_type)?;
    if data_type == current.data_type {
        return Ok(());
    }
    if current.generated.is_some() {
        return Err(format!(
            "{column} is computed by the database, so its type isn't its own to change."
        ));
    }
    if has_link(tx, table, column)? {
        return Err(format!(
            "{column} links to another table, whose key it has the type of. Remove the link \
             first."
        ));
    }
    let is_key = def.key_column().is_some_and(|key| key.name == column);
    if is_key && let Some(from) = linked_from(tx, table)? {
        return Err(format!(
            "{from} links to {table} by {column}, so its type has to stay as it is."
        ));
    }
    let failed = |e: String| {
        format!(
            "{column} couldn't be changed to {data_type}: {}",
            e.trim_end()
        )
    };
    // As for dropping a column, an index made on the table stands in the way even once dropped.
    let keyed = def
        .constraints
        .iter()
        .any(|c| c.is_key() && c.covers(column));
    if keyed || !def.indexes.is_empty() {
        let mut next = def.clone();
        for c in &mut next.columns {
            if c.name == column {
                c.data_type.clone_from(&data_type);
            }
        }
        rebuild(tx, table, &def, &next, Some(column)).map_err(failed)
    } else {
        exec(
            tx,
            &format!(
                "ALTER TABLE {} ALTER COLUMN {} SET DATA TYPE {data_type}",
                table.sql(),
                quote_ident(column)
            ),
        )
        .map_err(failed)
    }
}

fn set_column_not_null(
    tx: &Connection,
    table: TableId<'_>,
    column: &str,
    not_null: bool,
) -> Result<(), String> {
    require_unlocked_column(table, column)?;
    let (def, current) = read_column(tx, table, column)?;
    if current.not_null == not_null {
        return Ok(());
    }
    require_insertable(table, column, not_null, current.default.is_some())?;
    if not_null {
        let empty = count_rows(tx, table, &format!("{} IS NULL", quote_ident(column)))?;
        if empty > 0 {
            return Err(format!(
                "{empty} {} of {table} {} no {column}, so it can't be required yet.",
                if empty == 1 { "record" } else { "records" },
                if empty == 1 { "has" } else { "have" },
            ));
        }
    } else if let Some(key) = def.primary_key().filter(|key| key.covers(column)) {
        return Err(format!(
            "{column} is part of {} on {table}, which needs a value in it.",
            describe(key)
        ));
    }
    let sql = format!(
        "ALTER TABLE {} ALTER COLUMN {} {} NOT NULL",
        table.sql(),
        quote_ident(column),
        if not_null { "SET" } else { "DROP" }
    );
    with_indexes_aside(tx, table, &def, || exec(tx, &sql))
}

fn set_column_default(
    tx: &Connection,
    table: TableId<'_>,
    column: &str,
    default: Option<&str>,
) -> Result<(), String> {
    require_unlocked_column(table, column)?;
    let (def, current) = read_column(tx, table, column)?;
    let default = default_expression(default)?;
    require_insertable(table, column, current.not_null, default.is_some())?;
    if current.generated.is_some() {
        return Err(format!(
            "{column} is computed by the database, so it has no default."
        ));
    }
    let sql = match default {
        Some(default) => format!(
            "ALTER TABLE {} ALTER COLUMN {} SET DEFAULT {default}",
            table.sql(),
            quote_ident(column)
        ),
        None => format!(
            "ALTER TABLE {} ALTER COLUMN {} DROP DEFAULT",
            table.sql(),
            quote_ident(column)
        ),
    };
    with_indexes_aside(tx, table, &def, || exec(tx, &sql))
}

fn set_column_link(
    tx: &Connection,
    table: TableId<'_>,
    column: &str,
    link: Option<&LinkTarget>,
) -> Result<(), String> {
    require_unlocked_column(table, column)?;
    let (_, current) = read_column(tx, table, column)?;
    if let Some(target) = link {
        let key = link_key(tx, target)?;
        if key.data_type != current.data_type {
            return Err(format!(
                "{column} is {}, and the key of {} is {}. A link holds a key, so the two have to \
                 be the same type.",
                current.data_type, target.table_name, key.data_type
            ));
        }
    }
    // The fields that listed this table's records by the column were the old target's.
    forget_column(tx, table, column, false)?;
    if let Some(target) = link {
        insert_relationship(tx, table, column, target)?;
    }
    Ok(())
}

/// The columns a constraint is asked for over, each of them there and none of them twice.
fn constraint_columns(
    table: TableId<'_>,
    def: &TableDef,
    columns: &[String],
) -> Result<(), String> {
    if columns.is_empty() {
        return Err("A constraint covers at least one column.".to_string());
    }
    for (i, column) in columns.iter().enumerate() {
        if def.column(column).is_none() {
            return Err(format!("{table} has no column {column}."));
        }
        if columns[..i].contains(column) {
            return Err(format!("{column} is named twice."));
        }
    }
    Ok(())
}

/// Why a constraint can't be added or dropped: it's locked.
fn require_unlocked_constraint(
    table: TableId<'_>,
    kind: ConstraintKind,
    columns: &[String],
) -> Result<(), String> {
    let primary_key = kind == ConstraintKind::PrimaryKey;
    if !locked::is_constraint_locked(table.schema, table.name, primary_key, columns) {
        return Ok(());
    }
    Err(match columns.iter().find(|c| table.is_column_locked(c)) {
        Some(column) => format!(
            "RadioCrate relies on the column {column} of {table}, so the constraints on it \
             can't be changed."
        ),
        None => {
            format!("RadioCrate relies on the table {table}, so its primary key can't be changed.")
        }
    })
}

fn quoted_list(columns: &[String]) -> String {
    columns
        .iter()
        .map(|c| quote_ident(c))
        .collect::<Vec<_>>()
        .join(", ")
}

fn add_constraint(
    tx: &Connection,
    table: TableId<'_>,
    kind: ConstraintKind,
    columns: &[String],
) -> Result<(), String> {
    let def = read_table(tx, table)?;
    constraint_columns(table, &def, columns)?;
    require_unlocked_constraint(table, kind, columns)?;
    let wanted = match kind {
        ConstraintKind::PrimaryKey => ConstraintType::PrimaryKey,
        ConstraintKind::Unique => ConstraintType::Unique,
    };
    if kind == ConstraintKind::PrimaryKey
        && let Some(key) = def.primary_key()
    {
        return Err(format!(
            "{table} has a primary key already ({}). Remove it first.",
            key.columns.join(", ")
        ));
    }
    if def
        .constraints
        .iter()
        .any(|c| c.kind == wanted && c.columns == columns)
    {
        return Err(format!("{table} has that constraint already."));
    }
    let sql = format!(
        "ALTER TABLE {} ADD {} ({})",
        table.sql(),
        match kind {
            ConstraintKind::PrimaryKey => "PRIMARY KEY",
            ConstraintKind::Unique => "UNIQUE",
        },
        quoted_list(columns)
    );
    with_indexes_aside(tx, table, &def, || exec(tx, &sql)).map_err(|e| {
        if e.contains("duplicate") || e.contains("Duplicate") {
            format!(
                "Some records of {table} have the same {}, so {} can't be unique yet.",
                columns.join(" and "),
                if columns.len() == 1 { "it" } else { "they" }
            )
        } else if e.contains("NOT NULL") || e.contains("NULL") {
            format!(
                "Some records of {table} have no {}, and a primary key needs one in every record.",
                columns.join(" or ")
            )
        } else {
            e
        }
    })
}

fn drop_constraint(
    tx: &Connection,
    table: TableId<'_>,
    kind: ConstraintKind,
    columns: &[String],
) -> Result<(), String> {
    require_unlocked_constraint(table, kind, columns)?;
    let def = read_table(tx, table)?;
    let wanted = match kind {
        ConstraintKind::PrimaryKey => ConstraintType::PrimaryKey,
        ConstraintKind::Unique => ConstraintType::Unique,
    };
    let Some(index) = def
        .constraints
        .iter()
        .position(|c| c.kind == wanted && c.columns == columns)
    else {
        return Err(format!("{table} has no such constraint."));
    };
    if kind == ConstraintKind::PrimaryKey
        && let Some(from) = linked_from(tx, table)?
    {
        return Err(format!(
            "{from} links to {table} by its primary key. Remove that link first."
        ));
    }
    let mut next = def.clone();
    next.constraints.remove(index);
    rebuild(tx, table, &def, &next, None)
}

// ---------------------------------------------------------------------------
// Getting round what `DuckDB` won't alter
// ---------------------------------------------------------------------------

/// Runs a change to `table` with the indexes made on it out of the way, then makes them again:
/// `DuckDB` alters no table that has one. An index the change has left nothing to stand on (it
/// names a column that's gone, or renamed) fails the change.
fn with_indexes_aside(
    tx: &Connection,
    table: TableId<'_>,
    def: &TableDef,
    change: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    for index in &def.indexes {
        exec(
            tx,
            &format!(
                "DROP INDEX {}.{}",
                quote_ident(table.schema),
                quote_ident(&index.name)
            ),
        )?;
    }
    change()?;
    restore_indexes(tx, table, def)
}

fn restore_indexes(tx: &Connection, table: TableId<'_>, def: &TableDef) -> Result<(), String> {
    for index in &def.indexes {
        exec(tx, &index.sql).map_err(|e| {
            format!(
                "{table} has an index ({}) that this change would break: {}",
                index.name,
                e.trim_end()
            )
        })?;
    }
    Ok(())
}

/// The name a table goes by while it's being made anew.
fn rebuild_name(table: TableId<'_>) -> String {
    format!("{}__radiocrate_rebuild", table.name)
}

/// Makes `table` anew as `next` describes it, for a change `DuckDB` has no `ALTER` for: a table
/// like it is created beside it, the rows copied over, the old one dropped and the new one given
/// its name, with the indexes made on it put back. `next`'s columns are among `def`'s, by name;
/// `recast` names one whose type has changed, whose values are cast on the way over.
///
/// A column's type comes back from the catalog spelled out, so a column of a named enum type
/// (`file.format`) is remade as an enum of the same values, no longer tied to the name.
fn rebuild(
    tx: &Connection,
    table: TableId<'_>,
    def: &TableDef,
    next: &TableDef,
    recast: Option<&str>,
) -> Result<(), String> {
    let temporary = TableId {
        schema: table.schema,
        name: &rebuild_name(table),
    };
    let mut parts: Vec<String> = next
        .columns
        .iter()
        .map(|c| {
            let mut sql = format!("{} {}", quote_ident(&c.name), c.data_type);
            if let Some(expression) = &c.generated {
                sql.push_str(" GENERATED ALWAYS AS (");
                sql.push_str(expression);
                sql.push(')');
                return sql;
            }
            if let Some(default) = &c.default {
                sql.push_str(" DEFAULT ");
                sql.push_str(default);
            }
            if c.not_null {
                sql.push_str(" NOT NULL");
            }
            sql
        })
        .collect();
    for constraint in &next.constraints {
        parts.push(match constraint.kind {
            ConstraintType::PrimaryKey => {
                format!("PRIMARY KEY ({})", quoted_list(&constraint.columns))
            }
            ConstraintType::Unique => format!("UNIQUE ({})", quoted_list(&constraint.columns)),
            ConstraintType::Check | ConstraintType::ForeignKey => constraint.text.clone(),
        });
    }
    exec(
        tx,
        &format!("CREATE TABLE {} ({})", temporary.sql(), parts.join(", ")),
    )?;

    let copied: Vec<&ColumnDef> = next
        .columns
        .iter()
        .filter(|c| c.generated.is_none())
        .collect();
    let targets = copied
        .iter()
        .map(|c| quote_ident(&c.name))
        .collect::<Vec<_>>()
        .join(", ");
    let sources = copied
        .iter()
        .map(|c| {
            let name = quote_ident(&c.name);
            if recast == Some(c.name.as_str()) {
                format!("CAST({name} AS {})", c.data_type)
            } else {
                name
            }
        })
        .collect::<Vec<_>>()
        .join(", ");
    exec(
        tx,
        &format!(
            "INSERT INTO {} ({targets}) SELECT {sources} FROM {}",
            temporary.sql(),
            table.sql()
        ),
    )?;
    // Its indexes go with it.
    exec(tx, &format!("DROP TABLE {}", table.sql()))?;
    exec(
        tx,
        &format!(
            "ALTER TABLE {} RENAME TO {}",
            temporary.sql(),
            quote_ident(table.name)
        ),
    )?;
    restore_indexes(tx, table, def)
}

mod rewrite;

#[cfg(test)]
mod tests;
