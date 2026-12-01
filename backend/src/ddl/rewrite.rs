//! A `ddl` request's rewrites ([`DdlRewrite`]): the frontend's new text for the stored Querydown
//! that names what the request renames or drops, and the records the user chose to delete because
//! the change breaks them. Each is made in the request's transaction, ahead of its operations,
//! and has to find exactly one record: one that doesn't fails the whole request, since a rewrite
//! of a record that's gone means the frontend worked from a stale copy.

use api_schema::{DdlRewrite, FieldRef, Topic};
use duckdb::Connection;

use super::{TableId, found_one};
use crate::rpc::{delete_query_in, field_ref_condition, table_querydown_column};

/// The key of the user's Querydown prelude in `settings.settings`.
const PRELUDE_KEY: &str = "querydown_prelude";

/// The topics a rewrite changes.
pub(super) fn topics_of(rewrite: &DdlRewrite) -> &'static [Topic] {
    match rewrite {
        DdlRewrite::QueryDefinition { .. }
        | DdlRewrite::PlaylistDefinition { .. }
        | DdlRewrite::DeleteQuery { .. } => &[Topic::Sources],
        DdlRewrite::PresetDefinition { .. } | DdlRewrite::DeletePreset { .. } => &[Topic::Presets],
        DdlRewrite::ComputedColumnExpression { .. } => &[Topic::ComputedColumns],
        DdlRewrite::CustomComparisonExpression { .. } => &[Topic::CustomComparisons],
        DdlRewrite::TableQuerydown { .. } => &[Topic::TableSettings],
        DdlRewrite::FieldQuerydown { .. } => &[Topic::FieldMetadata],
        DdlRewrite::ContextualQuery { .. } => &[Topic::ContextualQueries],
        DdlRewrite::DeleteContextualQuery { .. } => {
            &[Topic::ContextualQueries, Topic::FieldMetadata]
        }
        DdlRewrite::Prelude { .. } => &[Topic::Settings],
    }
}

/// Makes one rewrite, or fails if its record isn't there.
pub(super) fn apply(tx: &Connection, rewrite: &DdlRewrite) -> Result<(), String> {
    match rewrite {
        DdlRewrite::QueryDefinition { id, definition } => {
            source_definition(tx, "query", id, definition)
        }
        DdlRewrite::PlaylistDefinition { id, definition } => {
            source_definition(tx, "playlist", id, definition)
        }
        DdlRewrite::PresetDefinition { id, definition } => found_one(
            execute(
                tx,
                "UPDATE app.preset SET definition = ?, modified_at = now()::timestamp::timestamp_s \
                 WHERE id = TRY_CAST(? AS UUID)",
                duckdb::params![definition, id],
            )?,
            || format!("There's no preset {id} to rewrite."),
        ),
        DdlRewrite::ComputedColumnExpression {
            schema_name,
            table_name,
            name,
            expression,
        } => named_expression(
            tx,
            ("computed_column", "computed column"),
            table(schema_name, table_name),
            name,
            expression.as_deref(),
        ),
        DdlRewrite::CustomComparisonExpression {
            schema_name,
            table_name,
            name,
            expression,
        } => named_expression(
            tx,
            ("custom_comparison", "custom comparison"),
            table(schema_name, table_name),
            name,
            expression.as_deref(),
        ),
        DdlRewrite::TableQuerydown {
            schema_name,
            table_name,
            setting,
            text,
        } => {
            let column = table_querydown_column(*setting);
            found_one(
                execute(
                    tx,
                    &format!(
                        "UPDATE metadata.\"table\" SET {column} = ? \
                         WHERE schema_name = ? AND table_name = ?"
                    ),
                    duckdb::params![text, schema_name, table_name],
                )?,
                || {
                    format!(
                        "{} has no table settings to rewrite.",
                        table(schema_name, table_name)
                    )
                },
            )
        }
        DdlRewrite::FieldQuerydown {
            schema_name,
            table_name,
            field,
            sorting,
            display,
        } => field_querydown(
            tx,
            schema_name,
            table_name,
            field,
            sorting.as_deref(),
            display.as_deref(),
        ),
        DdlRewrite::ContextualQuery { id, definition } => found_one(
            execute(
                tx,
                "UPDATE metadata.contextual_query SET query = ? WHERE id = TRY_CAST(? AS UUID)",
                duckdb::params![definition, id],
            )?,
            || format!("There's no contextual query {id} to rewrite."),
        ),
        DdlRewrite::Prelude { text } => prelude(tx, text),
        DdlRewrite::DeleteQuery { id } => found_one(usize::from(delete_query_in(tx, id)?), || {
            format!("There's no saved query {id} to delete.")
        }),
        DdlRewrite::DeletePreset { id } => found_one(
            execute(
                tx,
                "DELETE FROM app.preset WHERE id = TRY_CAST(? AS UUID)",
                duckdb::params![id],
            )?,
            || format!("There's no preset {id} to delete."),
        ),
        DdlRewrite::DeleteContextualQuery { id } => delete_contextual_query(tx, id),
    }
}

/// A table, as a message names it.
fn table<'a>(schema: &'a str, name: &'a str) -> TableId<'a> {
    TableId { schema, name }
}

fn execute(tx: &Connection, sql: &str, params: impl duckdb::Params) -> Result<usize, String> {
    tx.execute(sql, params).map_err(|e| e.to_string())
}

/// Rewrites the expression of a table's computed column or custom comparison: `kind` is the
/// table of `metadata` it's in, and what a message calls it.
fn named_expression(
    tx: &Connection,
    (kind, what): (&'static str, &'static str),
    table: TableId<'_>,
    name: &str,
    expression: Option<&str>,
) -> Result<(), String> {
    found_one(
        execute(
            tx,
            &format!(
                "UPDATE metadata.{kind} SET expression = ? \
                 WHERE schema_name = ? AND table_name = ? AND name = ?"
            ),
            duckdb::params![expression, table.schema, table.name, name],
        )?,
        || format!("{table} has no {what} {name} to rewrite."),
    )
}

/// Rewrites the user's prelude. Its default is empty, and a setting at its default has no row.
fn prelude(tx: &Connection, text: &str) -> Result<(), String> {
    let changed = if text.is_empty() {
        execute(
            tx,
            "DELETE FROM settings.settings WHERE \"key\" = ?",
            duckdb::params![PRELUDE_KEY],
        )?
    } else {
        execute(
            tx,
            "UPDATE settings.settings SET \"value\" = ? WHERE \"key\" = ?",
            duckdb::params![text, PRELUDE_KEY],
        )?
    };
    found_one(changed, || "There's no prelude to rewrite.".to_string())
}

/// Deletes a contextual query, and its field with it, in any table's form that shows it.
fn delete_contextual_query(tx: &Connection, id: &str) -> Result<(), String> {
    execute(
        tx,
        "DELETE FROM metadata.field \
         WHERE union_tag(field) = 'contextual_query' \
           AND union_extract(field, 'contextual_query') = TRY_CAST(? AS UUID)",
        duckdb::params![id],
    )?;
    found_one(
        execute(
            tx,
            "DELETE FROM metadata.contextual_query WHERE id = TRY_CAST(? AS UUID)",
            duckdb::params![id],
        )?,
        || format!("There's no contextual query {id} to delete."),
    )
}

/// Writes the definition of the query or playlist (`table`) that the source `id` wraps, and
/// bumps the source's `modified_at`, as `source.update_definition` does.
fn source_definition(
    tx: &Connection,
    table: &'static str,
    id: &str,
    definition: &str,
) -> Result<(), String> {
    let changed = execute(
        tx,
        &format!(
            "UPDATE app.{table} SET definition = ? \
             WHERE id = (SELECT {table} FROM app.source WHERE id = TRY_CAST(? AS UUID))"
        ),
        duckdb::params![definition, id],
    )?;
    let what = if table == "query" {
        "saved query"
    } else {
        "playlist"
    };
    found_one(changed, || format!("There's no {what} {id} to rewrite."))?;
    execute(
        tx,
        "UPDATE app.source SET modified_at = now()::timestamp::timestamp_s \
         WHERE id = TRY_CAST(? AS UUID)",
        duckdb::params![id],
    )?;
    Ok(())
}

/// Writes both of a field's Querydown settings, its sort and its display, on the row of
/// `metadata.field` it has.
fn field_querydown(
    tx: &Connection,
    schema_name: &str,
    table_name: &str,
    field: &FieldRef,
    sorting: Option<&str>,
    display: Option<&str>,
) -> Result<(), String> {
    let (condition, field_params) = field_ref_condition(field);
    let sql = format!(
        "UPDATE metadata.field SET sorting = ?, display = ? \
         WHERE schema_name = ? AND table_name = ? AND {condition}"
    );
    let mut params: Vec<&dyn duckdb::ToSql> = vec![&sorting, &display, &schema_name, &table_name];
    params.extend(field_params.iter().map(|p| p as &dyn duckdb::ToSql));
    let changed = execute(tx, &sql, duckdb::params_from_iter(params))?;
    found_one(changed, || {
        let field = match field {
            FieldRef::ColumnName(name) => format!("of the column {name}"),
            FieldRef::ComputedColumn(name) => format!("of the computed column {name}"),
            FieldRef::ContextualQuery(id) => format!("of the contextual query {id}"),
            FieldRef::MultiLink(link) => format!(
                "listing the {} records that link to it by {}",
                link.related_table_name, link.fk_column_name
            ),
        };
        format!(
            "{} has no settings for the field {field} to rewrite.",
            table(schema_name, table_name)
        )
    })
}
