//! The `dml` RPC method: arbitrary, introspection-driven writes to the database.
//!
//! A single request carries an ordered list of `insert` / `update` / `delete` operations, all run in
//! one transaction (see [`crate::server::AppState::write_mut`]). The handler introspects the live
//! schema at the start of every request and uses that — column nullability, unique constraints, and
//! the declared foreign-key graph — to validate and build each operation. Nothing about
//! the schema is hard-coded here; the same code works for user-added tables and columns.
//!
//! Deliberately "dumb" about referential integrity: it never cascades or nulls out references. A
//! delete simply fails if it would leave a dangling reference, and the client is responsible for
//! ordering a deletion tree leaves-first. See `plans/2026-07-dml-api.md` for the full contract.
//!
//! An operation names one record, and a request that deletes a rating can hold one for each of the
//! tens of thousands of tracks that had it. `DuckDB` takes a millisecond or more to run any
//! statement at all, and each delete also looks through every table that refers to its own, so a
//! request that size, run one statement to an operation, takes minutes. A run of operations that
//! differ only in the record they name is therefore made in one statement (see [`leading_run`]).
//! That changes how long a request takes and nothing else: what it does, what it returns and what
//! it refuses are the same.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::Path;

use api_schema::Topic;
use duckdb::Connection;
use duckdb::types::Value as DuckValue;
use introspection::{Column, Link, Schema, Table};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::attachments::{AttachmentStore, Disposal};
use crate::rpc::RpcErr;
use crate::server::AppState;

/// The `code` used for every DML error for now (an unknown/unclassified error). We may add specific
/// codes later.
const DML_ERROR_CODE: i32 = 1;

#[derive(Deserialize)]
struct DmlParams {
    operations: Vec<Operation>,
    /// Whether the audio file of every `file` record the request deletes is removed from the
    /// collection too (see [`crate::audio_removal`]). Off unless asked for.
    #[serde(default, rename = "deleteAudioFiles")]
    delete_audio_files: bool,
    /// Folders to delete whole along with that audio, as `collection.leftover_folders` names them
    /// (`./Artist/Album`). Only with `delete_audio_files`.
    #[serde(default, rename = "deleteFolders")]
    delete_folders: Vec<String>,
}

/// What a request removes from the collection along with the `file` records it deletes.
#[derive(Clone, Copy)]
struct AudioRemoval<'a> {
    collection: &'a Path,
    /// Folders to delete whole (see [`crate::audio_removal::stage`]).
    folders: &'a [String],
}

impl DmlParams {
    /// What the request removes from `collection`, if it asks to remove anything.
    fn audio_removal<'a>(
        &'a self,
        collection: &'a Path,
    ) -> Result<Option<AudioRemoval<'a>>, RpcErr> {
        if !self.delete_audio_files {
            if !self.delete_folders.is_empty() {
                return Err(validation_err(
                    "deleteFolders deletes folders along with audio files, so it needs deleteAudioFiles"
                        .to_string(),
                ));
            }
            return Ok(None);
        }
        Ok(Some(AudioRemoval {
            collection,
            folders: &self.delete_folders,
        }))
    }
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "lowercase")]
enum Operation {
    Insert {
        id: String,
        #[serde(default)]
        schema: Option<String>,
        table: String,
        values: Map<String, Value>,
    },
    Update {
        id: String,
        #[serde(default)]
        schema: Option<String>,
        table: String,
        #[serde(rename = "where")]
        where_: Map<String, Value>,
        values: Map<String, Value>,
    },
    Delete {
        id: String,
        #[serde(default)]
        schema: Option<String>,
        table: String,
        #[serde(rename = "where")]
        where_: Map<String, Value>,
    },
}

/// The schema an operation names no schema for, which introspection names tables in alone.
const CURRENT_SCHEMA: &str = "main";

/// The table an operation writes: the path of its schema, as introspection gives it (empty for the
/// current schema, `["app"]` for another of the database), and its name.
struct Target<'a> {
    schema: Vec<String>,
    name: &'a str,
}

impl Target<'_> {
    /// The table as SQL names it, quoted, with its schema if it's not the current one's.
    fn sql(&self) -> String {
        quote_qualified(&self.schema, self.name)
    }
}

/// The table as an error message names it: `app.playlist_track`, or `track` alone.
impl std::fmt::Display for Target<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for part in &self.schema {
            write!(f, "{part}.")?;
        }
        f.write_str(self.name)
    }
}

impl Operation {
    fn id(&self) -> &str {
        match self {
            Operation::Insert { id, .. }
            | Operation::Update { id, .. }
            | Operation::Delete { id, .. } => id,
        }
    }

    /// The operation's `values` map, or an empty map for `delete` (which has none). Used when
    /// scanning for operation-references, which may only appear in `values`.
    fn values(&self) -> Option<&Map<String, Value>> {
        match self {
            Operation::Insert { values, .. } | Operation::Update { values, .. } => Some(values),
            Operation::Delete { .. } => None,
        }
    }

    /// The table the operation writes: in the schema it names, or the current one (`main`) if it
    /// names none.
    fn target(&self) -> Target<'_> {
        let (Operation::Insert { schema, table, .. }
        | Operation::Update { schema, table, .. }
        | Operation::Delete { schema, table, .. }) = self;
        Target {
            schema: match schema.as_deref() {
                None | Some(CURRENT_SCHEMA) => Vec::new(),
                Some(name) => vec![name.to_string()],
            },
            name: table,
        }
    }

    fn produces_result(&self) -> bool {
        !matches!(self, Operation::Delete { .. })
    }
}

/// Handles a `dml` RPC request: validate, then run every operation in one transaction.
///
/// The topics it announces are those of the tables its operations touch (see [`TABLE_TOPICS`]).
pub(crate) fn handle(
    state: &AppState,
    origin: Option<&str>,
    params: Value,
) -> Result<Value, RpcErr> {
    let params: DmlParams = serde_json::from_value(params)
        .map_err(|e| validation_err(format!("invalid params: {e}")))?;
    validate_operations(&params.operations)?;
    let topics = topics_of(&params.operations);
    let audio = params.audio_removal(&state.collection_path)?;
    state.write_mut(origin, &topics, |conn| {
        run(conn, &params.operations, audio, &state.attachments)
    })
}

/// Every table the app's migrations create in the `main`, `app` and `metadata` schemas, by schema and
/// name, and the change topic a write to it announces. A table with no topic holds data that only
/// query results and the record editor show, and those reload only when the user asks. A table that
/// isn't listed at all is one the user created, which is data of the same kind. A test holds this
/// list to the migrations.
///
/// A relationship is part of the catalog the introspection query reads, so writing one announces
/// [`Topic::Schema`]: the app's own writes re-take the outside-writer fingerprint, so nothing else
/// would.
const TABLE_TOPICS: &[(&str, &str, Option<Topic>)] = &[
    ("app", "source", Some(Topic::Sources)),
    ("app", "query", Some(Topic::Sources)),
    ("app", "playlist", Some(Topic::Sources)),
    ("app", "source_folder", Some(Topic::Sources)),
    ("app", "preset", Some(Topic::Presets)),
    ("app", "built_in_preset_default", Some(Topic::Presets)),
    ("app", "playlist_track", None),
    // Attachments are data, not setup: an upload announces nothing either.
    ("app", "attachment", None),
    (
        "metadata",
        "contextual_query",
        Some(Topic::ContextualQueries),
    ),
    ("metadata", "field", Some(Topic::FieldMetadata)),
    ("metadata", "table", Some(Topic::TableSettings)),
    ("metadata", "computed_column", Some(Topic::ComputedColumns)),
    (
        "metadata",
        "custom_comparison",
        Some(Topic::CustomComparisons),
    ),
    ("metadata", "relationship", Some(Topic::Schema)),
    ("main", "rating", Some(Topic::Ratings)),
    ("main", "album", None),
    ("main", "artist", None),
    ("main", "credit", None),
    ("main", "file", None),
    ("main", "ignored_album", None),
    ("main", "artist_ignored_album", None),
    ("main", "play", None),
    ("main", "role", None),
    ("main", "tag", None),
    ("main", "track", None),
    ("main", "track_tag", None),
];

/// The topics a batch of operations changes, each once.
fn topics_of(operations: &[Operation]) -> Vec<Topic> {
    let topics: BTreeSet<Topic> = operations
        .iter()
        .filter_map(|op| {
            TABLE_TOPICS
                .iter()
                .find(|(schema, table, _)| {
                    let target = op.target();
                    let named = match target.schema.as_slice() {
                        [] => CURRENT_SCHEMA,
                        [name] => name.as_str(),
                        _ => return false,
                    };
                    *schema == named && *table == target.name
                })
                .and_then(|(_, _, topic)| *topic)
        })
        .collect();
    topics.into_iter().collect()
}

/// Introspects the schema, then runs the operations in order inside a single transaction, returning
/// the per-operation result object. The transaction rolls back on any error (via `Transaction`'s
/// drop) and only commits — and checkpoints, via `write_mut` — if every operation succeeds.
///
/// With `audio`, the audio files of the `file` records the request deletes are removed from the
/// collection as well, with the folders it names, in step with the transaction: moved aside before
/// it commits, so that one that can't be fails the request, and removed once it has.
///
/// The content of every `app.attachment` record the request deletes is removed from `attachments`
/// the same way, always (spec §9.1): an attachment's record is its existence.
fn run(
    conn: &mut Connection,
    operations: &[Operation],
    audio: Option<AudioRemoval<'_>>,
    attachments: &AttachmentStore,
) -> Result<Value, RpcErr> {
    let schema = introspect(conn)?;
    let tx = conn
        .transaction()
        .map_err(|e| RpcErr::from(e.to_string()))?;
    let files_before = match audio {
        Some(_) if deletes_files(operations) => Some(file_paths(&tx)?),
        _ => None,
    };
    let attachments_before = if deletes_attachments(operations) {
        Some(attachment_ids(&tx)?)
    } else {
        None
    };

    // op id -> returned row, for operations that produce a result. Doubles as the source for
    // resolving operation-references.
    let mut results: HashMap<String, Value> = HashMap::new();
    let mut rest = operations;
    while !rest.is_empty() {
        let (run, after) = rest.split_at(leading_run(&schema, rest));
        // A run the single statement can't vouch for is made one operation at a time, which is
        // where whatever is wrong with it gets reported.
        if run.len() == 1 || !do_run(&tx, &schema, run, &mut results)? {
            for op in run {
                do_operation(&tx, &schema, op, &mut results)?;
            }
        }
        rest = after;
    }

    let staged = match (audio, files_before) {
        (Some(audio), Some(before)) => {
            let after = file_paths(&tx)?;
            let gone: Vec<String> = before
                .into_iter()
                .filter(|(id, _)| !after.contains_key(id))
                .map(|(_, path)| path)
                .collect();
            Some(
                crate::audio_removal::stage(audio.collection, &gone, audio.folders)
                    .map_err(|message| validation_err(format!("{message} Nothing was deleted.")))?,
            )
        }
        _ => None,
    };

    let staged_attachments = match attachments_before {
        Some(before) => {
            let after = attachment_ids(&tx)?;
            let gone: Vec<String> = before.difference(&after).cloned().collect();
            match crate::attachments::stage(attachments, &gone, Disposal::Remove) {
                Ok(staged) => Some(staged),
                Err(message) => {
                    if let Some(staged) = staged {
                        staged.restore();
                    }
                    return Err(validation_err(format!("{message} Nothing was deleted.")));
                }
            }
        }
        None => None,
    };

    if let Err(e) = tx.commit() {
        if let Some(staged) = staged_attachments {
            staged.restore();
        }
        if let Some(staged) = staged {
            staged.restore();
        }
        return Err(RpcErr::from(e.to_string()));
    }
    if let Some(staged) = staged {
        staged.finish();
    }
    if let Some(staged) = staged_attachments {
        let (removed, bytes) = staged.finish();
        if removed > 0 {
            tracing::info!(removed, bytes, "removed deleted attachments' content");
        }
    }

    // Emit results in operation order for stable output.
    let mut out = Map::new();
    for op in operations {
        if let Some(row) = results.remove(op.id()) {
            out.insert(op.id().to_string(), row);
        }
    }
    Ok(Value::Object(out))
}

/// Whether any of `operations` deletes from the collection's `file` table.
fn deletes_files(operations: &[Operation]) -> bool {
    operations.iter().any(|op| {
        matches!(op, Operation::Delete { .. })
            && op.target().schema.is_empty()
            && op.target().name == "file"
    })
}

/// Whether any of `operations` deletes from `app.attachment`.
fn deletes_attachments(operations: &[Operation]) -> bool {
    operations.iter().any(|op| {
        matches!(op, Operation::Delete { .. })
            && op.target().schema == ["app"]
            && op.target().name == "attachment"
    })
}

/// Every `app.attachment` record's id.
fn attachment_ids(tx: &Connection) -> Result<HashSet<String>, RpcErr> {
    let read = || -> duckdb::Result<HashSet<String>> {
        let mut stmt = tx.prepare("SELECT id FROM app.attachment")?;
        stmt.query_map([], |row| row.get(0))?.collect()
    };
    read().map_err(|e| RpcErr::from(format!("couldn't read the attachments' ids: {e}")))
}

/// Every `file` record's path, by its id.
fn file_paths(tx: &Connection) -> Result<HashMap<String, String>, RpcErr> {
    let read = || -> duckdb::Result<HashMap<String, String>> {
        let mut stmt = tx.prepare("SELECT id::text, path FROM main.file")?;
        stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect()
    };
    read().map_err(|e| RpcErr::from(format!("couldn't read the files' paths: {e}")))
}

/// Runs one operation, keeping the row it returns, if it returns one.
fn do_operation(
    tx: &Connection,
    schema: &Schema,
    op: &Operation,
    results: &mut HashMap<String, Value>,
) -> Result<(), RpcErr> {
    let target = op.target();
    match op {
        Operation::Insert { id, values, .. } => {
            let row = do_insert(tx, schema, id, &target, values, results)?;
            results.insert(id.clone(), row);
        }
        Operation::Update {
            id, where_, values, ..
        } => {
            let row = do_update(tx, schema, id, &target, where_, values, results)?;
            results.insert(id.clone(), row);
        }
        Operation::Delete { id, where_, .. } => {
            do_delete(tx, schema, id, &target, where_)?;
        }
    }
    Ok(())
}

fn introspect(conn: &Connection) -> Result<Schema, RpcErr> {
    let json: String = conn
        .query_row(introspection::introspection_sql(), [], |row| row.get(0))
        .map_err(|e| RpcErr::from(format!("schema introspection failed: {e}")))?;
    Schema::parse(&json).map_err(RpcErr::from)
}

// ---------------------------------------------------------------------------
// Pre-execution validation (structural; failures carry `data: null`)
// ---------------------------------------------------------------------------

/// Validates cross-operation structure before touching the database: operation ids are unique, and
/// every operation-reference targets a strictly-preceding operation that produces a result. These
/// are the failures the spec reports "during validation", so their error `data` is `null`.
fn validate_operations(operations: &[Operation]) -> Result<(), RpcErr> {
    let mut seen_ids: BTreeSet<&str> = BTreeSet::new();
    for op in operations {
        if !seen_ids.insert(op.id()) {
            return Err(validation_err(format!(
                "duplicate operation id \"{}\"",
                op.id()
            )));
        }
    }

    // As we walk the list, `preceding` holds the ids of operations already seen, mapped to whether
    // they produce a result. A reference is valid only if its target is already in this map.
    let mut preceding: HashMap<&str, bool> = HashMap::new();
    for op in operations {
        if let Some(values) = op.values() {
            for (column, value) in values {
                let Some(reference) = as_reference(value)? else {
                    continue;
                };
                match preceding.get(reference) {
                    None => {
                        return Err(validation_err(format!(
                            "operation \"{}\" references \"{reference}\" on column \"{column}\", \
                             which is not a strictly-preceding operation",
                            op.id()
                        )));
                    }
                    Some(false) => {
                        return Err(validation_err(format!(
                            "operation \"{}\" references \"{reference}\" on column \"{column}\", \
                             which produces no result (only insert/update can be referenced)",
                            op.id()
                        )));
                    }
                    Some(true) => {}
                }
            }
        }
        preceding.insert(op.id(), op.produces_result());
    }
    Ok(())
}

/// If `value` is an operation-reference (`{ "id": "<operation-id>" }`), returns the referenced id.
/// Returns `None` for a plain scalar. A JSON object of any other shape is a malformed reference,
/// which is a validation error.
fn as_reference(value: &Value) -> Result<Option<&str>, RpcErr> {
    let Value::Object(map) = value else {
        return Ok(None);
    };
    match map.get("id") {
        Some(Value::String(id)) if map.len() == 1 => Ok(Some(id)),
        _ => Err(validation_err(
            "a reference value must be an object of the form { \"id\": \"<operation-id>\" }"
                .to_string(),
        )),
    }
}

// ---------------------------------------------------------------------------
// Per-operation execution (failures carry `data.operation.id`)
// ---------------------------------------------------------------------------

fn do_insert(
    tx: &Connection,
    schema: &Schema,
    op_id: &str,
    target: &Target<'_>,
    values: &Map<String, Value>,
    results: &HashMap<String, Value>,
) -> Result<Value, RpcErr> {
    let table = lookup_table(schema, target, op_id)?;
    if values.is_empty() {
        return Err(op_err(op_id, "insert has no values".to_string()));
    }

    // `columns` and `value_exprs` stay parallel: a provided column contributes a `?` placeholder
    // (with a matching bind); an auto-generated id column contributes a `gen_random_uuid()` literal.
    let mut columns = Vec::new();
    let mut value_exprs = Vec::new();
    let mut binds = Vec::new();
    for (column, value) in values {
        require_column(table, column, op_id)?;
        binds.push(resolve_value(
            schema, target, op_id, column, value, results,
        )?);
        columns.push(quote_ident(column));
        value_exprs.push("?".to_string());
    }

    // The database generates no ids for us — the schema declares `id uuid primary key` with no
    // default — so fill in any identifying UUID key column the client left out. This is what lets a
    // client insert a record and then reference its (server-generated) id from a later operation.
    for column in &table.columns {
        if is_autogenerated_id(table, column) && !values.contains_key(&column.name) {
            columns.push(quote_ident(&column.name));
            value_exprs.push("gen_random_uuid()".to_string());
        }
    }

    let sql = format!(
        "INSERT INTO {} ({}) VALUES ({}) RETURNING {}",
        target.sql(),
        columns.join(", "),
        value_exprs.join(", "),
        returning_list(table),
    );
    query_returning_row(tx, &sql, &binds, table, op_id)?
        .ok_or_else(|| op_err(op_id, "insert returned no row".to_string()))
}

/// Whether the DML API should auto-generate a value for `column` on insert: a `NOT NULL` `UUID`
/// column that is a table's single-column primary/unique key (i.e. an identifying id column). These
/// are the columns clients omit and expect the server to fill in and return.
fn is_autogenerated_id(table: &Table, column: &Column) -> bool {
    column
        .type_name
        .as_deref()
        .is_some_and(|t| t.eq_ignore_ascii_case("UUID"))
        && !column.nullable
        && table
            .unique_constraints
            .iter()
            .any(|constraint| constraint.len() == 1 && constraint[0] == column.name)
}

fn do_update(
    tx: &Connection,
    schema: &Schema,
    op_id: &str,
    target: &Target<'_>,
    where_: &Map<String, Value>,
    values: &Map<String, Value>,
    results: &HashMap<String, Value>,
) -> Result<Value, RpcErr> {
    let table = lookup_table(schema, target, op_id)?;
    if values.is_empty() {
        return Err(op_err(op_id, "update has no values".to_string()));
    }
    validate_where(table, where_, op_id)?;

    let mut assignments = Vec::new();
    let mut binds = Vec::new();
    for (column, value) in values {
        require_column(table, column, op_id)?;
        binds.push(resolve_value(
            schema, target, op_id, column, value, results,
        )?);
        assignments.push(format!("{} = ?", quote_ident(column)));
    }

    let (where_sql, where_binds) = build_where(where_, op_id)?;
    binds.extend(where_binds);

    let sql = format!(
        "UPDATE {} SET {} WHERE {} RETURNING {}",
        target.sql(),
        assignments.join(", "),
        where_sql,
        returning_list(table),
    );
    query_returning_row(tx, &sql, &binds, table, op_id)?.ok_or_else(|| {
        op_err(
            op_id,
            format!("update matched no rows in table \"{target}\""),
        )
    })
}

fn do_delete(
    tx: &Connection,
    schema: &Schema,
    op_id: &str,
    target: &Target<'_>,
    where_: &Map<String, Value>,
) -> Result<(), RpcErr> {
    let table = lookup_table(schema, target, op_id)?;
    validate_where(table, where_, op_id)?;
    let (where_sql, where_binds) = build_where(where_, op_id)?;

    // Dangling-reference check, evaluated against live transaction state: for every column that
    // references this table, fail if any still-present row points at a row we're about to delete.
    // A referencing table can be in another schema, which it's named with.
    for link in schema.incoming_links_in(&target.schema, target.name) {
        let dangling: bool = tx
            .query_row(
                &dangling_sql(link, target, &where_sql),
                duckdb::params_from_iter(where_binds.iter()),
                |row| row.get(0),
            )
            .map_err(|e| op_err(op_id, e.to_string()))?;
        if dangling {
            return Err(op_err(
                op_id,
                format!(
                    "cannot delete from \"{target}\": a row in \"{}\" still references it via \
                     column \"{}\"",
                    link.from_schema
                        .iter()
                        .chain([&link.from_table])
                        .map(String::as_str)
                        .collect::<Vec<_>>()
                        .join("."),
                    link.from_column
                ),
            ));
        }
    }

    let delete_sql = format!("DELETE FROM {} WHERE {}", target.sql(), where_sql);
    let affected = tx
        .execute(&delete_sql, duckdb::params_from_iter(where_binds.iter()))
        .map_err(|e| op_err(op_id, e.to_string()))?;
    if affected == 0 {
        return Err(op_err(
            op_id,
            format!("delete matched no rows in table \"{target}\""),
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Runs: operations that differ only in the record they name, made in one statement
// ---------------------------------------------------------------------------

/// The most operations one statement stands in for. Each is a few bound parameters.
const RUN_MAX: usize = 500;

/// How many of the operations `operations` starts with can be made in one statement: a run of
/// updates that set the same values, or of deletes, each naming a different record of one table by
/// the same columns. One, for an operation that begins no such run.
///
/// Left to be made one at a time, so that the run does exactly what its operations would in turn:
///
/// - an insert, or an update whose values name an earlier operation's record;
/// - an update that changes a column it's found by, whose later operations would be looking for
///   what an earlier one had changed;
/// - a delete from a table that refers to itself, where one record of the run could be what keeps
///   another from being deleted, depending on their order.
fn leading_run(schema: &Schema, operations: &[Operation]) -> usize {
    let Some(first) = operations.first() else {
        return 0;
    };
    let target = first.target();
    let (first_where, first_values) = match first {
        Operation::Insert { .. } => return 1,
        Operation::Update { where_, values, .. } => {
            let plain = values
                .iter()
                .all(|(column, value)| is_literal(value) && !where_.contains_key(column));
            if !plain {
                return 1;
            }
            (where_, Some(values))
        }
        Operation::Delete { where_, .. } => {
            let refers_to_itself = schema
                .incoming_links_in(&target.schema, target.name)
                .any(|link| link.from_schema == target.schema && link.from_table == target.name);
            if refers_to_itself {
                return 1;
            }
            (where_, None)
        }
    };
    if !names_a_record(first_where) {
        return 1;
    }

    let mut named = BTreeSet::from([record_name(first_where)]);
    let mut len = 1;
    for op in &operations[1..] {
        let (where_, values) = match op {
            Operation::Insert { .. } => break,
            Operation::Update { where_, values, .. } => (where_, Some(values)),
            Operation::Delete { where_, .. } => (where_, None),
        };
        let next = op.target();
        let alike = values == first_values
            && next.schema == target.schema
            && next.name == target.name
            && where_.len() == first_where.len()
            && where_.keys().eq(first_where.keys())
            && names_a_record(where_);
        // A record named twice is the next run's: the second update of it has its own row to
        // return, and the second delete of it has nothing left to delete.
        if !alike || len == RUN_MAX || !named.insert(record_name(where_)) {
            break;
        }
        len += 1;
    }
    len
}

/// Whether a value is one a statement binds as it is: not a reference to another operation's
/// record, nor anything else a column can't be given.
fn is_literal(value: &Value) -> bool {
    !value.is_object() && !value.is_array()
}

/// Whether a `where` is of the form that can name a record: some columns, each with a value.
fn names_a_record(where_: &Map<String, Value>) -> bool {
    !where_.is_empty()
        && where_
            .values()
            .all(|value| is_literal(value) && !value.is_null())
}

/// A `where`'s values as one string, to tell the records a run names apart.
fn record_name(where_: &Map<String, Value>) -> String {
    Value::Array(where_.values().cloned().collect()).to_string()
}

/// Makes a run (see [`leading_run`]) in one statement. `false`, with nothing written, when there's
/// something in it for the operations to report as they're made one at a time: a table or column
/// that isn't there, a record that isn't, a reference a delete would leave dangling.
fn do_run(
    tx: &Connection,
    schema: &Schema,
    run: &[Operation],
    results: &mut HashMap<String, Value>,
) -> Result<bool, RpcErr> {
    let first = &run[0];
    let target = first.target();
    let Some(table) = schema.table_in(&target.schema, target.name) else {
        return Ok(false);
    };
    let wheres: Vec<&Map<String, Value>> = run
        .iter()
        .filter_map(|op| match op {
            Operation::Update { where_, .. } | Operation::Delete { where_, .. } => Some(where_),
            Operation::Insert { .. } => None,
        })
        .collect();
    if wheres.len() != run.len() || validate_where(table, wheres[0], first.id()).is_err() {
        return Ok(false);
    }
    let Some(records) = RunRecords::new(&wheres) else {
        return Ok(false);
    };
    match first {
        Operation::Update { values, .. } => {
            update_run(tx, &target, table, run, &records, values, results)
        }
        Operation::Delete { .. } => delete_run(tx, schema, &target, run, &records),
        Operation::Insert { .. } => Ok(false),
    }
}

/// The records a run names: the columns it names them by, and each one's values for those.
struct RunRecords {
    columns: Vec<String>,
    values: Vec<Vec<DuckValue>>,
}

impl RunRecords {
    /// `None` when a value isn't one a statement can bind.
    fn new(wheres: &[&Map<String, Value>]) -> Option<Self> {
        let columns = wheres.first()?.keys().cloned().collect();
        let values = wheres
            .iter()
            .map(|where_| where_.values().map(json_scalar_to_duck).collect())
            .collect::<Result<_, _>>()
            .ok()?;
        Some(Self { columns, values })
    }

    /// The condition one record meets: `"track" = ? AND "artist" = ?`.
    fn one(&self) -> String {
        self.columns
            .iter()
            .map(|column| format!("{} = ?", quote_ident(column)))
            .collect::<Vec<_>>()
            .join(" AND ")
    }

    /// The condition the run's records meet and no others do, and the values it binds. A single
    /// column is looked up in the list of its values. Records named by several columns are each
    /// spelled out, behind a list of the first column's values: that's the part the database can
    /// answer quickly, and it leaves the spelled-out part few rows to look at.
    fn condition(&self) -> (String, Vec<DuckValue>) {
        let marks = vec!["?"; self.values.len()].join(", ");
        let listed = format!("{} IN ({marks})", quote_ident(&self.columns[0]));
        let firsts = self.values.iter().map(|record| record[0].clone());
        if self.columns.len() == 1 {
            return (listed, firsts.collect());
        }
        let each = vec![format!("({})", self.one()); self.values.len()].join(" OR ");
        let binds = firsts
            .chain(self.values.iter().flatten().cloned())
            .collect();
        (format!("{listed} AND ({each})"), binds)
    }

    /// An expression giving a row's place in the run, and the values it binds.
    fn position(&self) -> (String, Vec<DuckValue>) {
        let one = self.one();
        let whens = (0..self.values.len())
            .map(|index| format!("WHEN {one} THEN {index}"))
            .collect::<Vec<_>>()
            .join(" ");
        let binds = self.values.iter().flatten().cloned().collect();
        (format!("CASE {whens} END"), binds)
    }

    /// The columns the run names its records by, each as text: what tells one of the rows a
    /// statement returns from another.
    fn as_text(&self) -> String {
        self.columns
            .iter()
            .map(|column| format!("CAST({} AS TEXT)", quote_ident(column)))
            .collect::<Vec<_>>()
            .join(", ")
    }
}

/// A run of updates, in one statement. See [`do_run`] for what `false` means.
fn update_run(
    tx: &Connection,
    target: &Target<'_>,
    table: &Table,
    run: &[Operation],
    records: &RunRecords,
    values: &Map<String, Value>,
    results: &mut HashMap<String, Value>,
) -> Result<bool, RpcErr> {
    if values.is_empty() || values.keys().any(|column| table.column(column).is_none()) {
        return Ok(false);
    }
    let Ok(set_binds) = values
        .values()
        .map(json_scalar_to_duck)
        .collect::<Result<Vec<_>, _>>()
    else {
        return Ok(false);
    };
    let (condition, condition_binds) = records.condition();
    let key_count = records.columns.len();

    // Which row is which operation's: each operation has to find exactly one, and the rows the
    // update returns come back in no order.
    let (position, position_binds) = records.position();
    let find_sql = format!(
        "SELECT {position}, {} FROM {} WHERE {condition}",
        records.as_text(),
        target.sql(),
    );
    let find_binds: Vec<&DuckValue> = position_binds.iter().chain(&condition_binds).collect();
    let mut place_of: HashMap<Vec<Option<String>>, usize> = HashMap::new();
    let mut taken = BTreeSet::new();
    {
        let Ok(mut stmt) = tx.prepare(&find_sql) else {
            return Ok(false);
        };
        let Ok(mut rows) = stmt.query(duckdb::params_from_iter(find_binds)) else {
            return Ok(false);
        };
        loop {
            let Ok(next) = rows.next() else {
                return Ok(false);
            };
            let Some(row) = next else { break };
            let Ok(Some(place)) = row.get::<_, Option<usize>>(0) else {
                return Ok(false);
            };
            let Ok(key) = (1..=key_count)
                .map(|i| row.get(i))
                .collect::<Result<_, _>>()
            else {
                return Ok(false);
            };
            if !taken.insert(place) || place_of.insert(key, place).is_some() {
                return Ok(false);
            }
        }
    }
    if taken.len() != run.len() {
        return Ok(false);
    }

    let assignments = values
        .keys()
        .map(|column| format!("{} = ?", quote_ident(column)))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "UPDATE {} SET {assignments} WHERE {condition} RETURNING {}, {}",
        target.sql(),
        records.as_text(),
        returning_list(table),
    );
    // From here on something has been written, so a failure is the request's. It's reported
    // against the run's first operation, which is the one that would have met it.
    let first_id = run[0].id();
    let failed = |e: duckdb::Error| op_err(first_id, e.to_string());
    let binds: Vec<&DuckValue> = set_binds.iter().chain(&condition_binds).collect();
    let mut stmt = tx.prepare(&sql).map_err(failed)?;
    let mut rows = stmt
        .query(duckdb::params_from_iter(binds))
        .map_err(failed)?;
    let mut updated = 0;
    while let Some(row) = rows.next().map_err(failed)? {
        let key: Vec<Option<String>> = (0..key_count)
            .map(|i| row.get(i))
            .collect::<Result<_, _>>()
            .map_err(failed)?;
        let place = place_of.get(&key).ok_or_else(|| {
            op_err(
                first_id,
                format!("update changed a row of \"{target}\" that no operation named"),
            )
        })?;
        let mut object = Map::new();
        for (index, column) in table.columns.iter().enumerate() {
            let value: DuckValue = row.get(key_count + index).map_err(failed)?;
            object.insert(column.name.clone(), duck_to_json(value));
        }
        results.insert(run[*place].id().to_string(), Value::Object(object));
        updated += 1;
    }
    if updated != run.len() {
        return Err(op_err(
            first_id,
            format!(
                "update changed {updated} rows of \"{target}\" where {} were named",
                run.len()
            ),
        ));
    }
    Ok(true)
}

/// A run of deletes, in one statement. See [`do_run`] for what `false` means.
fn delete_run(
    tx: &Connection,
    schema: &Schema,
    target: &Target<'_>,
    run: &[Operation],
    records: &RunRecords,
) -> Result<bool, RpcErr> {
    let (condition, binds) = records.condition();

    // Every record has to be there, as each operation would find for itself.
    let count_sql = format!("SELECT count(*) FROM {} WHERE {condition}", target.sql());
    let Ok(found) = tx.query_row(&count_sql, duckdb::params_from_iter(binds.iter()), |row| {
        row.get::<_, usize>(0)
    }) else {
        return Ok(false);
    };
    if found != run.len() {
        return Ok(false);
    }

    // And none may be referred to. No table that refers to this one changes while the run is made
    // (it's not this table: see `leading_run`), so asking once for all of them is asking of each
    // in turn.
    for link in schema.incoming_links_in(&target.schema, target.name) {
        let Ok(dangling) = tx.query_row(
            &dangling_sql(link, target, &condition),
            duckdb::params_from_iter(binds.iter()),
            |row| row.get::<_, bool>(0),
        ) else {
            return Ok(false);
        };
        if dangling {
            return Ok(false);
        }
    }

    let first_id = run[0].id();
    let delete_sql = format!("DELETE FROM {} WHERE {condition}", target.sql());
    let deleted = tx
        .execute(&delete_sql, duckdb::params_from_iter(binds.iter()))
        .map_err(|e| op_err(first_id, e.to_string()))?;
    if deleted != run.len() {
        return Err(op_err(
            first_id,
            format!(
                "delete removed {deleted} rows of \"{target}\" where {} were named",
                run.len()
            ),
        ));
    }
    Ok(true)
}

/// Whether any row still refers, through `link`, to a row of `target` that meets `condition`.
fn dangling_sql(link: &Link, target: &Target<'_>, condition: &str) -> String {
    format!(
        "SELECT EXISTS(SELECT 1 FROM {from_table} f WHERE f.{from_column} IS NOT NULL \
         AND f.{from_column} IN (SELECT {to_column} FROM {del_table} WHERE {condition}))",
        from_table = quote_qualified(&link.from_schema, &link.from_table),
        from_column = quote_ident(&link.from_column),
        to_column = quote_ident(&link.to_column),
        del_table = target.sql(),
    )
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

fn lookup_table<'a>(
    schema: &'a Schema,
    target: &Target<'_>,
    op_id: &str,
) -> Result<&'a Table, RpcErr> {
    schema
        .table_in(&target.schema, target.name)
        .ok_or_else(|| op_err(op_id, format!("no such table \"{target}\"")))
}

fn require_column(table: &Table, column: &str, op_id: &str) -> Result<(), RpcErr> {
    if table.column(column).is_none() {
        return Err(op_err(
            op_id,
            format!("no such column \"{column}\" on table \"{}\"", table.name),
        ));
    }
    Ok(())
}

/// Validates that `where_` identifies exactly one row: its column set must equal some UNIQUE / PRIMARY
/// KEY constraint whose columns are all `NOT NULL`. (A nullable unique constraint can't guarantee a
/// single match, so we reject it.)
fn validate_where(table: &Table, where_: &Map<String, Value>, op_id: &str) -> Result<(), RpcErr> {
    if where_.is_empty() {
        return Err(op_err(op_id, "\"where\" must not be empty".to_string()));
    }
    for column in where_.keys() {
        require_column(table, column, op_id)?;
    }
    let where_columns: BTreeSet<&str> = where_.keys().map(String::as_str).collect();
    let identifies_one_row = table.unique_constraints.iter().any(|constraint| {
        let constraint_columns: BTreeSet<&str> = constraint.iter().map(String::as_str).collect();
        constraint_columns == where_columns
            && constraint
                .iter()
                .all(|c| table.column(c).is_some_and(|col| !col.nullable))
    });
    if !identifies_one_row {
        return Err(op_err(
            op_id,
            format!(
                "\"where\" columns {where_columns:?} do not match a non-null unique constraint on \
                 table \"{}\"",
                table.name
            ),
        ));
    }
    Ok(())
}

/// Builds a `col = ? AND …` clause and its binds from a `where` map. Rejects references and nulls:
/// a `where` value must be a scalar literal that can actually match a row.
fn build_where(
    where_: &Map<String, Value>,
    op_id: &str,
) -> Result<(String, Vec<DuckValue>), RpcErr> {
    let mut clauses = Vec::new();
    let mut binds = Vec::new();
    for (column, value) in where_ {
        if value.is_object() {
            return Err(op_err(
                op_id,
                format!("\"where\" value for \"{column}\" must be a literal, not a reference"),
            ));
        }
        if value.is_null() {
            return Err(op_err(
                op_id,
                format!("\"where\" value for \"{column}\" must not be null"),
            ));
        }
        binds.push(json_scalar_to_duck(value).map_err(|e| op_err(op_id, e))?);
        clauses.push(format!("{} = ?", quote_ident(column)));
    }
    Ok((clauses.join(" AND "), binds))
}

/// Resolves a `values` entry to a bind value. A scalar is a literal; an object `{ "id": ... }` is an
/// operation-reference, valid only on a foreign-key column, resolving to the referenced record's id.
fn resolve_value(
    schema: &Schema,
    target: &Target<'_>,
    op_id: &str,
    column: &str,
    value: &Value,
    results: &HashMap<String, Value>,
) -> Result<DuckValue, RpcErr> {
    match as_reference(value)? {
        None => json_scalar_to_duck(value).map_err(|e| op_err(op_id, e)),
        Some(reference) => {
            if schema
                .link_in(&target.schema, target.name, column)
                .is_none()
            {
                return Err(op_err(
                    op_id,
                    format!(
                        "column \"{column}\" is not a foreign key; operation-references are only \
                         allowed on foreign-key columns"
                    ),
                ));
            }
            let referenced_id = results
                .get(reference)
                .and_then(|row| row.get("id"))
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    op_err(
                        op_id,
                        format!("reference \"{reference}\" did not produce an id"),
                    )
                })?;
            Ok(DuckValue::Text(referenced_id.to_string()))
        }
    }
}

/// The `RETURNING` column list for a table: every column, with `UUID` columns cast to text so they
/// serialize as strings (matching the ids clients send and reference).
fn returning_list(table: &Table) -> String {
    table
        .columns
        .iter()
        .map(|column| {
            let ident = quote_ident(&column.name);
            if column
                .type_name
                .as_deref()
                .is_some_and(|t| t.eq_ignore_ascii_case("UUID"))
            {
                format!("CAST({ident} AS TEXT) AS {ident}")
            } else {
                ident
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// Runs a statement that `RETURNING`s the full row, reading the (at most one) result row into a JSON
/// object keyed by column name. Constraint violations surface here as the statement executes.
fn query_returning_row(
    tx: &Connection,
    sql: &str,
    binds: &[DuckValue],
    table: &Table,
    op_id: &str,
) -> Result<Option<Value>, RpcErr> {
    let mut stmt = tx.prepare(sql).map_err(|e| op_err(op_id, e.to_string()))?;
    let mut rows = stmt
        .query(duckdb::params_from_iter(binds.iter()))
        .map_err(|e| op_err(op_id, e.to_string()))?;
    let Some(row) = rows.next().map_err(|e| op_err(op_id, e.to_string()))? else {
        return Ok(None);
    };
    let mut object = Map::new();
    for (index, column) in table.columns.iter().enumerate() {
        let value: DuckValue = row.get(index).map_err(|e| op_err(op_id, e.to_string()))?;
        object.insert(column.name.clone(), duck_to_json(value));
    }
    Ok(Some(Value::Object(object)))
}

/// Quotes a SQL identifier, doubling any embedded quotes. Every table/column name we interpolate into
/// SQL goes through this; values are always bound as parameters, never interpolated.
pub(crate) fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// A table's name for SQL, preceded by the names of the schema it's in (none for the current one).
fn quote_qualified(schema: &[String], table: &str) -> String {
    schema
        .iter()
        .map(String::as_str)
        .chain([table])
        .map(quote_ident)
        .collect::<Vec<_>>()
        .join(".")
}

/// Converts a scalar JSON value to a `DuckDB` bind value. String values bind as text and rely on
/// `DuckDB`'s implicit casts to the target column type (e.g. text → UUID, text → enum).
fn json_scalar_to_duck(value: &Value) -> Result<DuckValue, String> {
    Ok(match value {
        Value::Null => DuckValue::Null,
        Value::Bool(b) => DuckValue::Boolean(*b),
        Value::String(s) => DuckValue::Text(s.clone()),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                DuckValue::BigInt(i)
            } else if let Some(u) = n.as_u64() {
                DuckValue::UBigInt(u)
            } else if let Some(f) = n.as_f64() {
                DuckValue::Double(f)
            } else {
                return Err(format!("unsupported numeric value: {n}"));
            }
        }
        Value::Array(_) | Value::Object(_) => {
            return Err("array and object literals are not supported as column values".to_string());
        }
    })
}

/// Converts a `DuckDB` value (from a `RETURNING` row) into JSON for the response.
// One arm per DuckDB type keeps the mapping readable and easy to audit against the schema, even where
// several arms share a body (e.g. every integer width widens the same way, and unrepresentable types
// collapse to null like the wildcard).
#[allow(clippy::match_same_arms)]
fn duck_to_json(value: DuckValue) -> Value {
    match value {
        DuckValue::Null => Value::Null,
        DuckValue::Boolean(b) => Value::Bool(b),
        DuckValue::TinyInt(n) => n.into(),
        DuckValue::SmallInt(n) => n.into(),
        DuckValue::Int(n) => n.into(),
        DuckValue::BigInt(n) => n.into(),
        DuckValue::UTinyInt(n) => n.into(),
        DuckValue::USmallInt(n) => n.into(),
        DuckValue::UInt(n) => n.into(),
        DuckValue::UBigInt(n) => n.into(),
        DuckValue::HugeInt(n) => {
            i64::try_from(n).map_or_else(|_| Value::String(n.to_string()), Into::into)
        }
        DuckValue::Float(f) => float_to_json(f64::from(f)),
        DuckValue::Double(f) => float_to_json(f),
        DuckValue::Decimal(d) => Value::String(d.to_string()),
        DuckValue::Timestamp(_, n) | DuckValue::Time64(_, n) => n.into(),
        DuckValue::Date32(n) => n.into(),
        DuckValue::Text(s) | DuckValue::Enum(s) => Value::String(s),
        DuckValue::Blob(bytes) => Value::String(to_hex(&bytes)),
        DuckValue::List(items) | DuckValue::Array(items) => {
            Value::Array(items.into_iter().map(duck_to_json).collect())
        }
        DuckValue::Struct(fields) => Value::Object(
            fields
                .iter()
                .map(|(k, v)| (k.clone(), duck_to_json(v.clone())))
                .collect(),
        ),
        // Interval / Map / Union have no natural JSON form and don't appear in our schema.
        _ => Value::Null,
    }
}

/// JSON can't represent NaN/infinity, so those become `null`.
fn float_to_json(f: f64) -> Value {
    serde_json::Number::from_f64(f).map_or(Value::Null, Value::Number)
}

fn to_hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut s = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        let _ = write!(s, "{byte:02x}");
    }
    s
}

fn op_err(op_id: &str, message: String) -> RpcErr {
    RpcErr {
        code: DML_ERROR_CODE,
        message,
        data: Some(json!({ "operation": { "id": op_id } })),
    }
}

fn validation_err(message: String) -> RpcErr {
    RpcErr {
        code: DML_ERROR_CODE,
        message,
        data: Some(Value::Null),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use duckdb::{Connection, params};
    use std::path::PathBuf;

    const FILE1: &str = "11111111-1111-1111-1111-111111111111";
    const TRACK1: &str = "22222222-2222-2222-2222-222222222222";
    const ALBUM1: &str = "33333333-3333-3333-3333-333333333333";
    const ARTIST1: &str = "44444444-4444-4444-4444-444444444444";
    const MISSING: &str = "99999999-9999-9999-9999-999999999999";

    /// A fresh in-memory database with the real migration schema applied, less
    /// the saved queries migration 0020 starts a library with, so that the
    /// tests count only the sources they make.
    fn setup() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrate_through(&mut conn, u32::MAX);
        conn.execute_batch("DELETE FROM app.source; DELETE FROM app.query;")
            .unwrap();
        conn
    }

    /// Runs a DML request against `conn`, mirroring [`handle`] but without the `AppState`/checkpoint
    /// wrapper (an in-memory database needs no checkpoint).
    fn dml(conn: &mut Connection, params: Value) -> Result<Value, RpcErr> {
        let params: DmlParams = serde_json::from_value(params)
            .map_err(|e| validation_err(format!("invalid params: {e}")))?;
        validate_operations(&params.operations)?;
        run(conn, &params.operations, None, &no_attachments())
    }

    /// A store no test that uses it puts anything in: its folder is never made.
    fn no_attachments() -> AttachmentStore {
        AttachmentStore::new(
            &std::env::temp_dir().join(format!("radiocrate-dml-none-{}", uuid::Uuid::new_v4())),
            1,
        )
    }

    fn insert_file(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO file (id, path, hash, size, format, duration, mtime, added) \
             VALUES (?, ?, ?, ?, ?, to_seconds(?), ?, now())",
            params![
                id,
                format!("/music/{id}.mp3"),
                vec![0u8, 1u8],
                1u32,
                "mp3",
                1.0f32,
                1i64
            ],
        )
        .unwrap();
    }

    fn insert_track(conn: &Connection, id: &str, file: &str, album: Option<&str>) {
        conn.execute(
            "INSERT INTO track (id, file, album, title) VALUES (?, ?, ?, ?)",
            params![id, file, album, "Track Title"],
        )
        .unwrap();
    }

    fn insert_album(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO album (id, title, year) VALUES (?, ?, ?)",
            params![id, "Abbey Road", 1969u16],
        )
        .unwrap();
    }

    fn insert_artist(conn: &Connection, id: &str, name: &str) {
        conn.execute(
            "INSERT INTO artist (id, name) VALUES (?, ?)",
            params![id, name],
        )
        .unwrap();
    }

    fn insert_credit(conn: &Connection, track: &str, artist: &str) {
        conn.execute(
            "INSERT INTO credit (track, artist, \"order\") VALUES (?, ?, ?)",
            params![track, artist, 1.0f32],
        )
        .unwrap();
    }

    fn count(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    // --- Insert -------------------------------------------------------------

    #[test]
    fn insert_returns_full_row() {
        let mut conn = setup();
        let out = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "a", "operation": "insert", "table": "artist", "values": { "name": "Beatles" } }
            ]}),
        )
        .unwrap();
        assert_eq!(out["a"]["name"], "Beatles");
        // The returned id is the database-generated UUID as a string.
        assert!(out["a"]["id"].as_str().unwrap().contains('-'));
        assert_eq!(
            count(&conn, "SELECT count(*) FROM artist WHERE name = 'Beatles'"),
            1
        );
    }

    #[test]
    fn insert_reference_resolves_to_preceding_insert_id() {
        let mut conn = setup();
        insert_file(&conn, FILE1);
        insert_track(&conn, TRACK1, FILE1, None);

        let out = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "art", "operation": "insert", "table": "artist", "values": { "name": "Beatles" } },
                { "id": "cr", "operation": "insert", "table": "credit",
                  "values": { "track": TRACK1, "artist": { "id": "art" }, "order": 1 } }
            ]}),
        )
        .unwrap();

        let new_artist_id = out["art"]["id"].as_str().unwrap();
        assert_eq!(out["cr"]["artist"], new_artist_id);
        assert_eq!(
            count(
                &conn,
                &format!("SELECT count(*) FROM credit WHERE artist = '{new_artist_id}'")
            ),
            1
        );
    }

    #[test]
    fn insert_uses_client_supplied_id_when_present() {
        let mut conn = setup();
        // The server auto-generates ids, but an explicitly supplied one takes precedence.
        let out = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "a", "operation": "insert", "table": "artist",
                  "values": { "id": ARTIST1, "name": "Beatles" } }
            ]}),
        )
        .unwrap();
        assert_eq!(out["a"]["id"], ARTIST1);
    }

    #[test]
    fn insert_duplicate_unique_name_fails() {
        let mut conn = setup();
        insert_artist(&conn, ARTIST1, "Beatles");
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "a", "operation": "insert", "table": "artist", "values": { "name": "Beatles" } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(json!({ "operation": { "id": "a" } })));
    }

    #[test]
    fn insert_reference_on_non_fk_column_rejected() {
        let mut conn = setup();
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "al", "operation": "insert", "table": "album", "values": { "title": "X" } },
                // `title` is not a foreign key, so it can't take an operation-reference.
                { "id": "a", "operation": "insert", "table": "artist", "values": { "name": { "id": "al" } } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(json!({ "operation": { "id": "a" } })));
    }

    // --- Update -------------------------------------------------------------

    #[test]
    fn update_by_primary_key_succeeds_and_returns_row() {
        let mut conn = setup();
        insert_artist(&conn, ARTIST1, "Beatles");
        let out = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "u", "operation": "update", "table": "artist",
                  "where": { "id": ARTIST1 }, "values": { "name": "The Beatles" } }
            ]}),
        )
        .unwrap();
        assert_eq!(out["u"]["name"], "The Beatles");
        assert_eq!(out["u"]["id"], ARTIST1);
    }

    #[test]
    fn update_by_alternate_unique_constraint_succeeds() {
        let mut conn = setup();
        insert_artist(&conn, ARTIST1, "Beatles");
        // `artist.name` is a NOT NULL UNIQUE constraint, so it's a valid `where` key.
        let out = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "u", "operation": "update", "table": "artist",
                  "where": { "name": "Beatles" }, "values": { "name": "The Beatles" } }
            ]}),
        )
        .unwrap();
        assert_eq!(out["u"]["name"], "The Beatles");
    }

    #[test]
    fn update_nonexistent_row_fails() {
        let mut conn = setup();
        insert_artist(&conn, ARTIST1, "Beatles");
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "u", "operation": "update", "table": "artist",
                  "where": { "id": MISSING }, "values": { "name": "Nobody" } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(json!({ "operation": { "id": "u" } })));
    }

    #[test]
    fn update_where_not_unique_constraint_rejected() {
        let mut conn = setup();
        insert_file(&conn, FILE1);
        insert_track(&conn, TRACK1, FILE1, None);
        // `title` is not a unique constraint, so it can't identify a single row.
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "u", "operation": "update", "table": "track",
                  "where": { "title": "Track Title" }, "values": { "title": "Retitled" } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(json!({ "operation": { "id": "u" } })));
    }

    // --- Delete: dangling-reference protection ------------------------------

    #[test]
    fn delete_album_with_referencing_tracks_rejected() {
        let mut conn = setup();
        insert_file(&conn, FILE1);
        insert_album(&conn, ALBUM1);
        insert_track(&conn, TRACK1, FILE1, Some(ALBUM1));
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "d", "operation": "delete", "table": "album", "where": { "id": ALBUM1 } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(json!({ "operation": { "id": "d" } })));
        assert_eq!(
            count(&conn, "SELECT count(*) FROM album"),
            1,
            "delete rolled back"
        );
    }

    /// Migration 0022's tables are linked to artists but not to albums, so the frontend can delete
    /// an album and ignore it in one request (its artist links naming the new `ignored_album` by
    /// reference), and can't delete an ignored album's artist or the ignored album without its
    /// artist links.
    #[test]
    fn an_ignored_album_outlives_its_album_and_is_tied_to_its_artists() {
        let mut conn = setup();
        insert_album(&conn, ALBUM1);
        insert_artist(&conn, ARTIST1, "Beatles");
        let out = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "d", "operation": "delete", "table": "album", "where": { "id": ALBUM1 } },
                { "id": "ig", "operation": "insert", "table": "ignored_album",
                  "values": { "title": "Abbey Road", "year": 1969,
                              "timestamp": "2026-01-15 12:00:00", "reason": "Meh" } },
                { "id": "ar", "operation": "insert", "table": "artist_ignored_album",
                  "values": { "artist": ARTIST1, "ignored_album": { "id": "ig" } } }
            ]}),
        )
        .unwrap();
        assert_eq!(out["ar"]["ignored_album"], out["ig"]["id"]);
        assert_eq!(count(&conn, "SELECT count(*) FROM album"), 0);

        let delete = |table: &str, column: &str, value: &str| {
            json!({ "operations": [
                { "id": "d", "operation": "delete", "table": table, "where": { column: value } }
            ]})
        };
        let ignored = out["ig"]["id"].as_str().unwrap().to_string();
        assert!(dml(&mut conn, delete("artist", "id", ARTIST1)).is_err());
        assert!(dml(&mut conn, delete("ignored_album", "id", &ignored)).is_err());
        assert_eq!(count(&conn, "SELECT count(*) FROM ignored_album"), 1);
    }

    #[test]
    fn delete_album_referenced_from_another_schema_rejected() {
        let mut conn = setup();
        insert_album(&conn, ALBUM1);
        conn.execute_batch(&format!(
            "CREATE SCHEMA lastfm; CREATE TABLE lastfm.scrobble (album UUID); \
             INSERT INTO lastfm.scrobble VALUES ('{ALBUM1}'); \
             INSERT INTO metadata.relationship VALUES ('lastfm', 'scrobble', 'album', 'main', 'album');"
        ))
        .unwrap();
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "d", "operation": "delete", "table": "album", "where": { "id": ALBUM1 } }
            ]}),
        )
        .unwrap_err();
        assert!(
            err.message.contains("\"lastfm.scrobble\""),
            "{}",
            err.message
        );
        assert_eq!(count(&conn, "SELECT count(*) FROM album"), 1);
    }

    #[test]
    fn null_out_references_then_delete_album_succeeds() {
        let mut conn = setup();
        insert_file(&conn, FILE1);
        insert_album(&conn, ALBUM1);
        insert_track(&conn, TRACK1, FILE1, Some(ALBUM1));
        dml(
            &mut conn,
            json!({ "operations": [
                { "id": "u", "operation": "update", "table": "track",
                  "where": { "id": TRACK1 }, "values": { "album": null } },
                { "id": "d", "operation": "delete", "table": "album", "where": { "id": ALBUM1 } }
            ]}),
        )
        .unwrap();
        assert_eq!(count(&conn, "SELECT count(*) FROM album"), 0);
        assert_eq!(
            count(&conn, "SELECT count(*) FROM track WHERE album IS NULL"),
            1
        );
    }

    #[test]
    fn delete_file_referenced_by_track_rejected_but_ordered_delete_succeeds() {
        let mut conn = setup();
        insert_file(&conn, FILE1);
        insert_track(&conn, TRACK1, FILE1, None);

        // Deleting the file alone is rejected: the track still references it.
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "d", "operation": "delete", "table": "file", "where": { "id": FILE1 } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(json!({ "operation": { "id": "d" } })));

        // Deleting the track first, then the file, succeeds.
        dml(
            &mut conn,
            json!({ "operations": [
                { "id": "dt", "operation": "delete", "table": "track", "where": { "id": TRACK1 } },
                { "id": "df", "operation": "delete", "table": "file", "where": { "id": FILE1 } }
            ]}),
        )
        .unwrap();
        assert_eq!(count(&conn, "SELECT count(*) FROM file"), 0);
        assert_eq!(count(&conn, "SELECT count(*) FROM track"), 0);
    }

    #[test]
    fn delete_artist_requires_deleting_credits_first() {
        let mut conn = setup();
        insert_file(&conn, FILE1);
        insert_track(&conn, TRACK1, FILE1, None);
        insert_artist(&conn, ARTIST1, "Beatles");
        insert_credit(&conn, TRACK1, ARTIST1);

        // Omitting the credit delete is rejected (the credit still references the artist).
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "d", "operation": "delete", "table": "artist", "where": { "id": ARTIST1 } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(json!({ "operation": { "id": "d" } })));

        // Deleting the credit first, then the artist, succeeds.
        dml(
            &mut conn,
            json!({ "operations": [
                { "id": "dc", "operation": "delete", "table": "credit",
                  "where": { "track": TRACK1, "artist": ARTIST1 } },
                { "id": "da", "operation": "delete", "table": "artist", "where": { "id": ARTIST1 } }
            ]}),
        )
        .unwrap();
        assert_eq!(count(&conn, "SELECT count(*) FROM artist"), 0);
        assert_eq!(count(&conn, "SELECT count(*) FROM credit"), 0);
    }

    #[test]
    fn delete_matching_zero_rows_fails() {
        let mut conn = setup();
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "d", "operation": "delete", "table": "artist", "where": { "id": MISSING } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(json!({ "operation": { "id": "d" } })));
    }

    // --- Cross-operation validation -----------------------------------------

    #[test]
    fn reference_to_later_operation_rejected_during_validation() {
        let mut conn = setup();
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "cr", "operation": "insert", "table": "credit",
                  "values": { "track": TRACK1, "artist": { "id": "art" } } },
                { "id": "art", "operation": "insert", "table": "artist", "values": { "name": "Beatles" } }
            ]}),
        )
        .unwrap_err();
        // Validation error, before any operation ran: data is null.
        assert_eq!(err.data, Some(Value::Null));
    }

    #[test]
    fn reference_to_nonexistent_operation_rejected_during_validation() {
        let mut conn = setup();
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "a", "operation": "insert", "table": "artist",
                  "values": { "name": { "id": "ghost" } } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(Value::Null));
    }

    #[test]
    fn reference_to_delete_operation_rejected_during_validation() {
        let mut conn = setup();
        insert_artist(&conn, ARTIST1, "Beatles");
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "d", "operation": "delete", "table": "artist", "where": { "id": ARTIST1 } },
                { "id": "a", "operation": "insert", "table": "artist",
                  "values": { "name": { "id": "d" } } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(Value::Null));
    }

    #[test]
    fn duplicate_operation_ids_rejected_during_validation() {
        let mut conn = setup();
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "x", "operation": "insert", "table": "artist", "values": { "name": "A" } },
                { "id": "x", "operation": "insert", "table": "artist", "values": { "name": "B" } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(Value::Null));
    }

    // --- Transaction atomicity ----------------------------------------------

    #[test]
    fn whole_request_rolls_back_when_one_operation_fails() {
        let mut conn = setup();
        insert_artist(&conn, ARTIST1, "Beatles");
        // First op would succeed; second violates the unique name constraint.
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "ok", "operation": "insert", "table": "artist", "values": { "name": "Wings" } },
                { "id": "bad", "operation": "insert", "table": "artist", "values": { "name": "Beatles" } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(json!({ "operation": { "id": "bad" } })));
        // The first insert must have been rolled back.
        assert_eq!(
            count(&conn, "SELECT count(*) FROM artist WHERE name = 'Wings'"),
            0
        );
    }

    // --- Sources and playlists (migration 0006) -----------------------------

    const SOURCE1: &str = "55555555-5555-5555-5555-555555555555";
    const PLAYLIST1: &str = "66666666-6666-6666-6666-666666666666";
    const ENTRY1: &str = "77777777-7777-7777-7777-777777777777";

    /// The request that creates a playlist holding [`TRACK1`], as the frontend sends it: the
    /// source's `timestamp_s` columns take plain strings, which `DuckDB` casts implicitly.
    fn create_playlist(conn: &mut Connection) -> Result<Value, RpcErr> {
        dml(
            conn,
            json!({ "operations": [
                { "id": "e0", "operation": "insert", "schema": "app", "table": "playlist",
                  "values": { "id": PLAYLIST1, "definition": "{}" } },
                { "id": "e1", "operation": "insert", "schema": "app", "table": "source",
                  "values": { "id": SOURCE1, "name": "Mix", "created_at": "2026-10-06 12:34:56",
                              "modified_at": "2026-10-06 12:34:56", "last_play": "2026-10-06 12:34:56",
                              "source_folder": null, "position": -1, "playlist": { "id": "e0" } } },
                { "id": "e2", "operation": "insert", "schema": "app", "table": "playlist_track",
                  "values": { "id": ENTRY1, "playlist": PLAYLIST1, "track": TRACK1, "position": 1.5 } }
            ]}),
        )
    }

    #[test]
    fn insert_source_with_string_timestamps_succeeds() {
        let mut conn = setup();
        insert_file(&conn, FILE1);
        insert_track(&conn, TRACK1, FILE1, None);
        let out = create_playlist(&mut conn).unwrap();
        assert_eq!(out["e1"]["playlist"], PLAYLIST1);
        assert_eq!(
            count(
                &conn,
                "SELECT epoch(created_at)::bigint FROM app.source WHERE name = 'Mix'"
            ),
            1_791_290_096
        );
        assert_eq!(out["e2"]["position"], 1.5);
    }

    #[test]
    fn delete_playlist_requires_entries_then_source_first() {
        let mut conn = setup();
        insert_file(&conn, FILE1);
        insert_track(&conn, TRACK1, FILE1, None);
        create_playlist(&mut conn).unwrap();

        // The source still names the playlist, and the entry still names it too.
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "e0", "operation": "delete", "schema": "app", "table": "playlist", "where": { "id": PLAYLIST1 } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(json!({ "operation": { "id": "e0" } })));
        // The entry still names the playlist after its source goes.
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "e0", "operation": "delete", "schema": "app", "table": "source", "where": { "id": SOURCE1 } },
                { "id": "e1", "operation": "delete", "schema": "app", "table": "playlist", "where": { "id": PLAYLIST1 } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(json!({ "operation": { "id": "e1" } })));
        assert_eq!(
            count(&conn, "SELECT count(*) FROM app.source"),
            1,
            "rolled back"
        );

        dml(
            &mut conn,
            json!({ "operations": [
                { "id": "e0", "operation": "delete", "schema": "app", "table": "playlist_track", "where": { "id": ENTRY1 } },
                { "id": "e1", "operation": "delete", "schema": "app", "table": "source", "where": { "id": SOURCE1 } },
                { "id": "e2", "operation": "delete", "schema": "app", "table": "playlist", "where": { "id": PLAYLIST1 } }
            ]}),
        )
        .unwrap();
        for table in ["playlist_track", "source", "playlist"] {
            assert_eq!(
                count(&conn, &format!("SELECT count(*) FROM app.{table}")),
                0
            );
        }
        // The track itself is untouched.
        assert_eq!(count(&conn, "SELECT count(*) FROM track"), 1);
    }

    #[test]
    fn delete_track_held_by_a_playlist_rejected() {
        let mut conn = setup();
        insert_file(&conn, FILE1);
        insert_track(&conn, TRACK1, FILE1, None);
        create_playlist(&mut conn).unwrap();
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "e0", "operation": "delete", "table": "track", "where": { "id": TRACK1 } }
            ]}),
        )
        .unwrap_err();
        assert_eq!(err.data, Some(json!({ "operation": { "id": "e0" } })));
    }

    /// A schema of the user's beside the app's: `lastfm.scrobble` links to the app's `track`, and to
    /// `lastfm.artist`, which shares its name with the app's.
    fn with_lastfm(conn: &Connection) {
        conn.execute_batch(
            "CREATE SCHEMA lastfm;
             CREATE TABLE lastfm.artist (id UUID PRIMARY KEY, name TEXT NOT NULL);
             CREATE TABLE lastfm.scrobble (
               id UUID PRIMARY KEY, track UUID, artist UUID, note TEXT
             );
             INSERT INTO metadata.relationship VALUES
               ('lastfm', 'scrobble', 'track', 'main', 'track'),
               ('lastfm', 'scrobble', 'artist', 'lastfm', 'artist');",
        )
        .unwrap();
    }

    #[test]
    fn an_operation_naming_a_schema_writes_that_schemas_table() {
        let mut conn = setup();
        with_lastfm(&conn);
        insert_file(&conn, FILE1);
        insert_track(&conn, TRACK1, FILE1, None);
        let out = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "a", "operation": "insert", "schema": "lastfm", "table": "artist",
                  "values": { "name": "Prince" } },
                // References resolve through the links of the operation's own schema: to its
                // `artist`, and on to the app's `track`.
                { "id": "s", "operation": "insert", "schema": "lastfm", "table": "scrobble",
                  "values": { "artist": { "id": "a" }, "track": TRACK1, "note": "first" } }
            ]}),
        )
        .unwrap();
        let artist = out["a"]["id"].as_str().unwrap().to_string();
        let scrobble = out["s"]["id"].as_str().unwrap().to_string();
        assert_eq!(out["s"]["artist"], artist.as_str());
        // The app's `artist` of the same name is untouched.
        assert_eq!(count(&conn, "SELECT count(*) FROM main.artist"), 0);
        assert_eq!(count(&conn, "SELECT count(*) FROM lastfm.artist"), 1);

        let out = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "u", "operation": "update", "schema": "lastfm", "table": "scrobble",
                  "where": { "id": scrobble }, "values": { "note": "again" } }
            ]}),
        )
        .unwrap();
        assert_eq!(out["u"]["note"], "again");

        // The scrobble still refers to the artist, so it goes first.
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "d", "operation": "delete", "schema": "lastfm", "table": "artist",
                  "where": { "id": artist } }
            ]}),
        )
        .unwrap_err();
        assert!(err.message.contains("lastfm.scrobble"), "{}", err.message);
        dml(
            &mut conn,
            json!({ "operations": [
                { "id": "d0", "operation": "delete", "schema": "lastfm", "table": "scrobble",
                  "where": { "id": scrobble } },
                { "id": "d1", "operation": "delete", "schema": "lastfm", "table": "artist",
                  "where": { "id": artist } }
            ]}),
        )
        .unwrap();
        assert_eq!(count(&conn, "SELECT count(*) FROM lastfm.artist"), 0);
    }

    #[test]
    fn an_operation_naming_no_schema_or_main_writes_the_apps_table() {
        let mut conn = setup();
        with_lastfm(&conn);
        dml(
            &mut conn,
            json!({ "operations": [
                { "id": "a", "operation": "insert", "table": "artist",
                  "values": { "name": "Prince" } },
                { "id": "b", "operation": "insert", "schema": "main", "table": "artist",
                  "values": { "name": "Bowie" } }
            ]}),
        )
        .unwrap();
        assert_eq!(count(&conn, "SELECT count(*) FROM main.artist"), 2);
        assert_eq!(count(&conn, "SELECT count(*) FROM lastfm.artist"), 0);
        // A table only another schema has is no table of the app's.
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "s", "operation": "insert", "table": "scrobble",
                  "values": { "note": "x" } }
            ]}),
        )
        .unwrap_err();
        assert!(err.message.contains("no such table"), "{}", err.message);
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "s", "operation": "insert", "schema": "nowhere", "table": "artist",
                  "values": { "name": "x" } }
            ]}),
        )
        .unwrap_err();
        assert!(
            err.message.contains("no such table \"nowhere.artist\""),
            "{}",
            err.message
        );
    }

    #[test]
    fn a_reference_must_be_a_link_of_the_operations_own_schema() {
        let mut conn = setup();
        with_lastfm(&conn);
        // `note` links nowhere, in either schema.
        let err = dml(
            &mut conn,
            json!({ "operations": [
                { "id": "a", "operation": "insert", "table": "artist",
                  "values": { "name": "Prince" } },
                { "id": "s", "operation": "insert", "schema": "lastfm", "table": "scrobble",
                  "values": { "note": { "id": "a" } } }
            ]}),
        )
        .unwrap_err();
        assert!(err.message.contains("not a foreign key"), "{}", err.message);
    }

    // --- Runs: like operations made in one statement ---------------------------

    /// `n` tracks, each with a file of its own, on `album`: the tracks' ids and the files'.
    fn insert_tracks(conn: &Connection, n: usize, album: Option<&str>) -> Vec<(String, String)> {
        (0..n)
            .map(|i| {
                let track = format!("00000000-0000-0000-0001-{i:012}");
                let file = format!("00000000-0000-0000-0002-{i:012}");
                insert_file(conn, &file);
                insert_track(conn, &track, &file, album);
                conn.execute(
                    "UPDATE track SET title = ? WHERE id = ?",
                    params![format!("Track {i}"), track],
                )
                .unwrap();
                (track, file)
            })
            .collect()
    }

    fn operation_id(err: &RpcErr) -> Option<&str> {
        err.data.as_ref()?["operation"]["id"].as_str()
    }

    fn ops(conn: &Connection, request: &Value) -> (Schema, Vec<Operation>) {
        let params: DmlParams = serde_json::from_value(request.clone()).unwrap();
        (introspect(conn).unwrap(), params.operations)
    }

    #[test]
    fn a_run_is_like_operations_on_different_records() {
        let conn = setup();
        let update = |id: &str, track: &str, values: Value| {
            json!({ "id": id, "operation": "update", "table": "track",
                    "where": { "id": track }, "values": values })
        };
        let delete = |id: &str, table: &str, key: &str| json!({ "id": id, "operation": "delete", "table": table, "where": { "id": key } });
        let run = |operations: Value| {
            let (schema, operations) = ops(&conn, &json!({ "operations": operations }));
            leading_run(&schema, &operations)
        };

        // Updates that set the same values, up to one that sets others.
        assert_eq!(
            run(json!([
                update("a", "t1", json!({ "album": null })),
                update("b", "t2", json!({ "album": null })),
                update("c", "t3", json!({ "album": ALBUM1 })),
            ])),
            2
        );
        // The same record again starts another run.
        assert_eq!(
            run(json!([
                update("a", "t1", json!({ "album": null })),
                update("b", "t1", json!({ "album": null })),
            ])),
            1
        );
        // An update of the column it's found by is on its own, and so is one naming another
        // operation's record.
        assert_eq!(
            run(json!([
                update("a", "t1", json!({ "id": "t9" })),
                update("b", "t2", json!({ "id": "t9" })),
            ])),
            1
        );
        assert_eq!(
            run(json!([
                update("a", "t1", json!({ "album": { "id": "x" } })),
                update("b", "t2", json!({ "album": { "id": "x" } })),
            ])),
            1
        );
        // Deletes from one table, up to the first from another.
        assert_eq!(
            run(json!([
                delete("a", "track", "t1"),
                delete("b", "track", "t2"),
                delete("c", "file", "f1"),
            ])),
            2
        );
        // A table that refers to itself is deleted from one record at a time.
        let folders = json!([
            { "id": "a", "operation": "delete", "schema": "app", "table": "source_folder",
              "where": { "id": "f1" } },
            { "id": "b", "operation": "delete", "schema": "app", "table": "source_folder",
              "where": { "id": "f2" } },
        ]);
        assert_eq!(run(folders), 1);
        // No run is longer than one statement takes.
        let many: Vec<Value> = (0..RUN_MAX + 10)
            .map(|i| delete(&format!("d{i}"), "track", &format!("t{i}")))
            .collect();
        assert_eq!(run(Value::Array(many)), RUN_MAX);
    }

    #[test]
    fn a_run_of_updates_returns_each_operations_own_row() {
        let mut conn = setup();
        insert_album(&conn, ALBUM1);
        let tracks = insert_tracks(&conn, 4, Some(ALBUM1));
        // Named out of order, so that a row can only be matched to its operation by what it is.
        let order = [2, 0, 3, 1];
        let operations: Vec<Value> = order
            .iter()
            .map(|&i| {
                json!({ "id": format!("u{i}"), "operation": "update", "table": "track",
                        "where": { "id": tracks[i].0 }, "values": { "album": null } })
            })
            .collect();
        let out = dml(&mut conn, json!({ "operations": operations })).unwrap();
        for i in order {
            let row = &out[format!("u{i}")];
            assert_eq!(row["id"], tracks[i].0);
            assert_eq!(row["title"], format!("Track {i}"));
            assert_eq!(row["album"], Value::Null);
        }
        assert_eq!(
            count(&conn, "SELECT count(*) FROM track WHERE album IS NULL"),
            4
        );
    }

    #[test]
    fn a_run_names_records_by_several_columns() {
        let mut conn = setup();
        let tracks = insert_tracks(&conn, 3, None);
        insert_artist(&conn, ARTIST1, "Beatles");
        for (track, _) in &tracks {
            insert_credit(&conn, track, ARTIST1);
            conn.execute(
                "INSERT INTO play (track, timestamp) VALUES (?, '2026-01-01 10:00:00'), \
                 (?, '2026-01-02 10:00:00')",
                params![track, track],
            )
            .unwrap();
        }
        let credits: Vec<Value> = tracks
            .iter()
            .enumerate()
            .map(|(i, (track, _))| {
                json!({ "id": format!("c{i}"), "operation": "update", "table": "credit",
                        "where": { "track": track, "artist": ARTIST1 },
                        "values": { "order": 7 } })
            })
            .collect();
        let out = dml(&mut conn, json!({ "operations": credits })).unwrap();
        for (i, (track, _)) in tracks.iter().enumerate() {
            assert_eq!(out[format!("c{i}")]["track"], *track);
            assert_eq!(out[format!("c{i}")]["order"], 7.0);
        }

        // One play of each track goes, found by its track and its time; the other stays.
        let plays: Vec<Value> = tracks
            .iter()
            .enumerate()
            .map(|(i, (track, _))| {
                json!({ "id": format!("p{i}"), "operation": "delete", "table": "play",
                        "where": { "track": track, "timestamp": "2026-01-01 10:00:00" } })
            })
            .collect();
        dml(&mut conn, json!({ "operations": plays })).unwrap();
        assert_eq!(
            count(
                &conn,
                "SELECT count(*) FROM play WHERE timestamp = '2026-01-02 10:00:00'"
            ),
            3
        );
        assert_eq!(count(&conn, "SELECT count(*) FROM play"), 3);
    }

    #[test]
    fn a_long_deletion_is_made_in_a_few_statements() {
        let mut conn = setup();
        insert_album(&conn, ALBUM1);
        let n = RUN_MAX * 2 + 3;
        let tracks = insert_tracks(&conn, n, Some(ALBUM1));
        // Clear every track's album, delete the album, then every track, then every file.
        let mut operations: Vec<Value> = tracks
            .iter()
            .enumerate()
            .map(|(i, (track, _))| {
                json!({ "id": format!("u{i}"), "operation": "update", "table": "track",
                        "where": { "id": track }, "values": { "album": null } })
            })
            .collect();
        operations.push(
            json!({ "id": "album", "operation": "delete", "table": "album",
                                "where": { "id": ALBUM1 } }),
        );
        for (i, (track, _)) in tracks.iter().enumerate() {
            operations.push(json!({ "id": format!("t{i}"), "operation": "delete",
                                    "table": "track", "where": { "id": track } }));
        }
        for (i, (_, file)) in tracks.iter().enumerate() {
            operations.push(json!({ "id": format!("f{i}"), "operation": "delete",
                                    "table": "file", "where": { "id": file } }));
        }
        let out = dml(&mut conn, json!({ "operations": operations })).unwrap();
        assert_eq!(out.as_object().unwrap().len(), n);
        assert_eq!(out[format!("u{}", n - 1)]["id"], tracks[n - 1].0);
        assert_eq!(count(&conn, "SELECT count(*) FROM track"), 0);
        assert_eq!(count(&conn, "SELECT count(*) FROM file"), 0);
        assert_eq!(count(&conn, "SELECT count(*) FROM album"), 0);
    }

    #[test]
    fn a_run_with_a_record_that_isnt_there_fails_on_that_operation() {
        let mut conn = setup();
        insert_album(&conn, ALBUM1);
        let tracks = insert_tracks(&conn, 2, Some(ALBUM1));
        let named = [&tracks[0].0, MISSING, &tracks[1].0];
        let updates: Vec<Value> = named
            .iter()
            .enumerate()
            .map(|(i, track)| {
                json!({ "id": format!("u{i}"), "operation": "update", "table": "track",
                        "where": { "id": track }, "values": { "album": null } })
            })
            .collect();
        let err = dml(&mut conn, json!({ "operations": updates })).unwrap_err();
        assert_eq!(operation_id(&err), Some("u1"));
        assert!(err.message.contains("matched no rows"), "{}", err.message);
        // The update before it was rolled back with the rest.
        assert_eq!(
            count(&conn, "SELECT count(*) FROM track WHERE album IS NULL"),
            0
        );

        conn.execute_batch("UPDATE track SET album = NULL; DELETE FROM album;")
            .unwrap();
        let deletes: Vec<Value> = named
            .iter()
            .enumerate()
            .map(|(i, track)| {
                json!({ "id": format!("d{i}"), "operation": "delete", "table": "track",
                        "where": { "id": track } })
            })
            .collect();
        let err = dml(&mut conn, json!({ "operations": deletes })).unwrap_err();
        assert_eq!(operation_id(&err), Some("d1"));
        assert_eq!(count(&conn, "SELECT count(*) FROM track"), 2);
    }

    #[test]
    fn a_run_of_deletes_fails_on_the_one_that_would_dangle() {
        let mut conn = setup();
        let tracks = insert_tracks(&conn, 3, None);
        // The first and last files' tracks go first; the middle file's track stays.
        let mut operations = vec![
            json!({ "id": "t0", "operation": "delete", "table": "track",
                    "where": { "id": tracks[0].0 } }),
            json!({ "id": "t2", "operation": "delete", "table": "track",
                    "where": { "id": tracks[2].0 } }),
        ];
        for (i, (_, file)) in tracks.iter().enumerate() {
            operations.push(json!({ "id": format!("f{i}"), "operation": "delete",
                                    "table": "file", "where": { "id": file } }));
        }
        let err = dml(&mut conn, json!({ "operations": operations })).unwrap_err();
        assert_eq!(operation_id(&err), Some("f1"));
        assert!(
            err.message.contains("still references it"),
            "{}",
            err.message
        );
        assert_eq!(count(&conn, "SELECT count(*) FROM track"), 3);
        assert_eq!(count(&conn, "SELECT count(*) FROM file"), 3);
    }

    #[test]
    fn a_record_updated_twice_running_returns_a_row_each_time() {
        let mut conn = setup();
        insert_album(&conn, ALBUM1);
        let tracks = insert_tracks(&conn, 2, Some(ALBUM1));
        let update = |id: &str, track: &str| {
            json!({ "id": id, "operation": "update", "table": "track",
                    "where": { "id": track }, "values": { "album": null } })
        };
        let out = dml(
            &mut conn,
            json!({ "operations": [
                update("a", &tracks[0].0),
                update("b", &tracks[1].0),
                update("c", &tracks[1].0),
                update("d", &tracks[0].0),
            ]}),
        )
        .unwrap();
        assert_eq!(out["a"]["id"], tracks[0].0);
        assert_eq!(out["b"]["id"], tracks[1].0);
        assert_eq!(out["c"]["id"], tracks[1].0);
        assert_eq!(out["d"]["id"], tracks[0].0);
    }

    #[test]
    fn folders_are_deleted_innermost_first_and_no_other_way() {
        let mut conn = setup();
        let folders = [
            "00000000-0000-0000-0003-000000000001",
            "00000000-0000-0000-0003-000000000002",
            "00000000-0000-0000-0003-000000000003",
        ];
        conn.execute(
            "INSERT INTO app.source_folder (id, name, parent) VALUES \
             (?1, 'top', NULL), (?2, 'mid', ?1), (?3, 'low', ?2)",
            params![folders[0], folders[1], folders[2]],
        )
        .unwrap();
        let delete = |order: [usize; 3]| {
            let operations: Vec<Value> = order
                .iter()
                .map(|&i| {
                    json!({ "id": format!("d{i}"), "operation": "delete", "schema": "app",
                            "table": "source_folder", "where": { "id": folders[i] } })
                })
                .collect();
            json!({ "operations": operations })
        };
        let err = dml(&mut conn, delete([0, 1, 2])).unwrap_err();
        assert_eq!(operation_id(&err), Some("d0"));
        assert_eq!(count(&conn, "SELECT count(*) FROM app.source_folder"), 3);
        dml(&mut conn, delete([2, 1, 0])).unwrap();
        assert_eq!(count(&conn, "SELECT count(*) FROM app.source_folder"), 0);
    }

    /// `TABLE_TOPICS` lists every table the migrations leave in the `main`,
    /// `app` and `metadata` schemas, and nothing else, so a migration that adds
    /// an app table has to decide whether it's live.
    #[test]
    fn every_app_table_has_a_place_in_the_topic_map() {
        let conn = setup();
        let schema = introspect(&conn).unwrap();
        let migrated: BTreeSet<(&str, &str)> = schema
            .tables
            .iter()
            .filter_map(|t| match t.schema.as_slice() {
                [] => Some((CURRENT_SCHEMA, t.name.as_str())),
                [name] if name == "app" => Some(("app", t.name.as_str())),
                [name] if name == "metadata" => Some(("metadata", t.name.as_str())),
                _ => None,
            })
            .collect();
        let mapped: BTreeSet<(&str, &str)> = TABLE_TOPICS
            .iter()
            .map(|(schema, table, _)| (*schema, *table))
            .collect();
        assert_eq!(mapped, migrated);
    }

    /// A folder of its own under the system's temporary one, standing in for the collection a
    /// request's audio files are removed from. Removed when dropped.
    struct Collection(PathBuf);

    impl Collection {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("radiocrate-dml-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&root).unwrap();
            Collection(root)
        }

        /// Records a file at `relative` as `id`, and writes it to disk if `on_disk`.
        fn add(&self, conn: &Connection, id: &str, relative: &str, on_disk: bool) {
            let path = self.0.join(relative);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            if on_disk {
                std::fs::write(&path, b"audio").unwrap();
            }
            conn.execute(
                "INSERT INTO file (id, path, hash, size, format, duration, mtime, added) \
                 VALUES (?, ?, ?, ?, ?, to_seconds(?), ?, now())",
                params![
                    id,
                    format!("./{relative}"),
                    vec![0u8],
                    5u32,
                    "flac",
                    1.0f32,
                    1i64
                ],
            )
            .unwrap();
        }

        fn has(&self, relative: &str) -> bool {
            self.0.join(relative).exists()
        }

        /// The names in folder `relative`, sorted: whatever was moved aside and left there shows.
        fn names(&self, relative: &str) -> Vec<String> {
            let mut names: Vec<String> = std::fs::read_dir(self.0.join(relative))
                .unwrap()
                .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            names.sort();
            names
        }

        /// Runs a DML request as [`handle`] would for this collection.
        fn dml(&self, conn: &mut Connection, params: Value) -> Result<Value, RpcErr> {
            let params: DmlParams = serde_json::from_value(params)
                .map_err(|e| validation_err(format!("invalid params: {e}")))?;
            validate_operations(&params.operations)?;
            let audio = params.audio_removal(&self.0)?;
            run(conn, &params.operations, audio, &no_attachments())
        }
    }

    impl Drop for Collection {
        fn drop(&mut self) {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                for dir in std::fs::read_dir(&self.0).into_iter().flatten().flatten() {
                    let _ = std::fs::set_permissions(
                        dir.path(),
                        std::fs::Permissions::from_mode(0o755),
                    );
                }
            }
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    const FILE2: &str = "11111111-1111-1111-1111-222222222222";
    const FILE3: &str = "11111111-1111-1111-1111-333333333333";
    const FILE4: &str = "11111111-1111-1111-1111-444444444444";

    fn delete_file(id: &str, file: &str) -> Value {
        json!({ "id": id, "operation": "delete", "table": "file", "where": { "id": file } })
    }

    #[test]
    fn deleting_file_records_can_delete_their_audio() {
        let mut conn = setup();
        let collection = Collection::new();
        collection.add(&conn, FILE1, "A/one.flac", true);
        // Already missing from disk, which is no failure.
        collection.add(&conn, FILE2, "A/two.flac", false);
        collection.add(&conn, FILE3, "A/three.flac", true);

        collection
            .dml(
                &mut conn,
                json!({ "deleteAudioFiles": true, "operations": [
                    delete_file("a", FILE1),
                    delete_file("b", FILE2),
                ]}),
            )
            .unwrap();

        assert_eq!(count(&conn, "SELECT count(*) FROM file"), 1);
        assert_eq!(collection.names("A"), vec!["three.flac"]);
    }

    #[test]
    fn deleting_audio_removes_the_folders_it_leaves_empty() {
        let mut conn = setup();
        let collection = Collection::new();
        collection.add(&conn, FILE1, "Artist/Album 1/one.flac", true);
        collection.add(&conn, FILE2, "Artist/Album 2/two.flac", true);
        std::fs::write(collection.0.join("Artist/Album 2/cover.jpg"), b"").unwrap();
        collection.add(&conn, FILE3, "Lone/Deep/Er/three.flac", true);
        collection.add(&conn, FILE4, "root.flac", true);
        // A folder that was empty already, which no removal left so.
        std::fs::create_dir_all(collection.0.join("Empty")).unwrap();

        collection
            .dml(
                &mut conn,
                json!({ "deleteAudioFiles": true, "operations": [
                    delete_file("a", FILE1),
                    delete_file("b", FILE2),
                    delete_file("c", FILE3),
                    delete_file("d", FILE4),
                ]}),
            )
            .unwrap();

        // The album with its cover stays, and so the artist does too; the chain of folders left
        // empty goes, up to the collection, which stays however empty.
        assert_eq!(collection.names(""), vec!["Artist", "Empty"]);
        assert_eq!(collection.names("Artist"), vec!["Album 2"]);
        assert_eq!(collection.names("Artist/Album 2"), vec!["cover.jpg"]);
        assert!(collection.0.is_dir());
    }

    /// Writes a file that isn't audio, with no record, at `relative`.
    fn write_other(collection: &Collection, relative: &str) {
        let path = collection.0.join(relative);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }

    #[test]
    fn deleting_audio_can_delete_the_folders_it_names_whole() {
        let mut conn = setup();
        let collection = Collection::new();
        collection.add(&conn, FILE1, "Artist/Album/one.flac", true);
        collection.add(&conn, FILE2, "Artist/Album/two.flac", true);
        write_other(&collection, "Artist/Album/cover.jpg");
        write_other(&collection, "Artist/Album/Scans/back.jpg");
        collection.add(&conn, FILE3, "Other/three.flac", true);

        collection
            .dml(
                &mut conn,
                json!({
                    "deleteAudioFiles": true,
                    "deleteFolders": ["./Artist/Album"],
                    "operations": [delete_file("a", FILE1), delete_file("b", FILE2)],
                }),
            )
            .unwrap();

        // The album went whole, and the artist's folder, left empty, after it.
        assert_eq!(collection.names(""), vec!["Other"]);
        assert_eq!(count(&conn, "SELECT count(*) FROM file"), 1);
    }

    #[test]
    fn a_named_folder_that_would_keep_audio_is_left_alone() {
        let mut conn = setup();
        let collection = Collection::new();
        collection.add(&conn, FILE1, "A/one.flac", true);
        collection.add(&conn, FILE2, "A/two.flac", true);
        write_other(&collection, "A/cover.jpg");

        collection
            .dml(
                &mut conn,
                json!({
                    "deleteAudioFiles": true,
                    "deleteFolders": ["./A"],
                    "operations": [delete_file("a", FILE1)],
                }),
            )
            .unwrap();

        assert_eq!(collection.names("A"), vec!["cover.jpg", "two.flac"]);
    }

    #[test]
    fn folders_are_deleted_only_with_audio() {
        let mut conn = setup();
        let collection = Collection::new();
        collection.add(&conn, FILE1, "A/one.flac", true);

        let err = collection
            .dml(
                &mut conn,
                json!({ "deleteFolders": ["./A"], "operations": [delete_file("a", FILE1)] }),
            )
            .unwrap_err();
        assert!(
            err.message.contains("needs deleteAudioFiles"),
            "{}",
            err.message
        );
        assert_eq!(count(&conn, "SELECT count(*) FROM file"), 1);

        let err = collection
            .dml(
                &mut conn,
                json!({
                    "deleteAudioFiles": true,
                    "deleteFolders": ["./A/../.."],
                    "operations": [delete_file("a", FILE1)],
                }),
            )
            .unwrap_err();
        assert!(
            err.message.contains("isn’t in the collection’s folder"),
            "{}",
            err.message
        );
        assert_eq!(collection.names("A"), vec!["one.flac"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_cant_be_removed_fails_the_deletion_and_all_is_put_back() {
        use std::os::unix::fs::PermissionsExt;

        let mut conn = setup();
        let collection = Collection::new();
        collection.add(&conn, FILE1, "Free/Album/one.flac", true);
        write_other(&collection, "Free/Album/cover.jpg");
        collection.add(&conn, FILE2, "Locked/Album/two.flac", true);
        write_other(&collection, "Locked/Album/cover.jpg");
        let locked = collection.0.join("Locked");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();
        if std::fs::write(locked.join("probe"), b"").is_ok() {
            // Permissions don't hold this user back (root): there's nothing to test.
            return;
        }

        let err = collection
            .dml(
                &mut conn,
                json!({
                    "deleteAudioFiles": true,
                    "deleteFolders": ["./Free/Album", "./Locked/Album"],
                    "operations": [delete_file("a", FILE1), delete_file("b", FILE2)],
                }),
            )
            .unwrap_err();

        assert!(
            err.message.contains("the folder “./Locked/Album”"),
            "{}",
            err.message
        );
        assert!(
            err.message.ends_with("Nothing was deleted."),
            "{}",
            err.message
        );
        assert_eq!(count(&conn, "SELECT count(*) FROM file"), 2);
        assert_eq!(collection.names("Free"), vec!["Album"]);
        assert_eq!(
            collection.names("Free/Album"),
            vec!["cover.jpg", "one.flac"]
        );
        assert_eq!(
            collection.names("Locked/Album"),
            vec!["cover.jpg", "two.flac"]
        );
    }

    #[test]
    fn deleting_file_records_leaves_their_audio_unless_asked() {
        let mut conn = setup();
        let collection = Collection::new();
        collection.add(&conn, FILE1, "A/one.flac", true);

        collection
            .dml(
                &mut conn,
                json!({ "deleteAudioFiles": false, "operations": [delete_file("a", FILE1)] }),
            )
            .unwrap();
        assert_eq!(count(&conn, "SELECT count(*) FROM file"), 0);
        assert!(collection.has("A/one.flac"));

        // And with the flag left out, as every other caller sends it.
        collection.add(&conn, FILE2, "A/two.flac", true);
        collection
            .dml(
                &mut conn,
                json!({ "operations": [delete_file("b", FILE2)] }),
            )
            .unwrap();
        assert!(collection.has("A/two.flac"));
    }

    #[test]
    fn a_failed_deletion_leaves_the_audio() {
        let mut conn = setup();
        let collection = Collection::new();
        collection.add(&conn, FILE1, "A/one.flac", true);
        collection.add(&conn, FILE2, "A/two.flac", true);
        insert_track(&conn, TRACK1, FILE2, None);

        // The second delete would leave the track dangling.
        collection
            .dml(
                &mut conn,
                json!({ "deleteAudioFiles": true, "operations": [
                    delete_file("a", FILE1),
                    delete_file("b", FILE2),
                ]}),
            )
            .unwrap_err();

        assert_eq!(count(&conn, "SELECT count(*) FROM file"), 2);
        assert_eq!(collection.names("A"), vec!["one.flac", "two.flac"]);
    }

    #[test]
    fn audio_outside_the_collection_fails_the_deletion() {
        let mut conn = setup();
        let collection = Collection::new();
        collection.add(&conn, FILE1, "A/one.flac", true);
        conn.execute(
            "UPDATE file SET path = './A/../../elsewhere.flac' WHERE id = ?",
            params![FILE1],
        )
        .unwrap();

        let err = collection
            .dml(
                &mut conn,
                json!({ "deleteAudioFiles": true, "operations": [delete_file("a", FILE1)] }),
            )
            .unwrap_err();

        assert!(
            err.message.contains("isn’t in the collection’s folder"),
            "{}",
            err.message
        );
        assert!(
            err.message.ends_with("Nothing was deleted."),
            "{}",
            err.message
        );
        assert_eq!(count(&conn, "SELECT count(*) FROM file"), 1);
    }

    #[cfg(unix)]
    #[test]
    fn audio_that_cant_be_removed_fails_the_deletion_and_is_put_back() {
        use std::os::unix::fs::PermissionsExt;

        let mut conn = setup();
        let collection = Collection::new();
        collection.add(&conn, FILE1, "A/one.flac", true);
        collection.add(&conn, FILE2, "B/two.flac", true);
        collection.add(&conn, FILE3, "C/three.flac", true);
        let locked = collection.0.join("B");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();
        if std::fs::write(locked.join("probe"), b"").is_ok() {
            // Permissions don't hold this user back (root): there's nothing to test.
            return;
        }

        let err = collection
            .dml(
                &mut conn,
                json!({ "deleteAudioFiles": true, "operations": [
                    delete_file("a", FILE1),
                    delete_file("b", FILE2),
                    delete_file("c", FILE3),
                ]}),
            )
            .unwrap_err();

        assert!(err.message.contains("./B/two.flac"), "{}", err.message);
        assert!(
            err.message.ends_with("Nothing was deleted."),
            "{}",
            err.message
        );
        assert_eq!(count(&conn, "SELECT count(*) FROM file"), 3);
        // Whichever were moved aside before the failure are back.
        assert_eq!(collection.names("A"), vec!["one.flac"]);
        assert_eq!(collection.names("B"), vec!["two.flac"]);
        assert_eq!(collection.names("C"), vec!["three.flac"]);
    }
}
