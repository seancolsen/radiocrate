//! The locked entities: the tables and columns `RadioCrate` relies on, which it
//! won't let the user rename, alter or drop.
//!
//! The user's own tables and columns sit beside the app's in the same
//! database, and the user can change those as they like, from the Data
//! structure page and the record editor (the `ddl` RPC method). What keeps the
//! app's own out of reach is this list and nothing else: nothing about it is
//! stored in the database. An entity on the list is **locked**; one that isn't
//! is the user's, however it got there, so a table or a column made from
//! outside the app (a `DuckDB` client) is theirs to change without anything
//! having to be told about it.
//!
//! A locked table doesn't lock what's in it. Its columns are locked one by one,
//! so a column the user adds to `track` is theirs: they can rename it, change
//! it and drop it.
//!
//! A constraint isn't listed. It's locked when it covers a locked column, and
//! so is the primary key of a locked table, whatever it covers: see
//! [`is_constraint_locked`].
//!
//! # Keeping it current
//!
//! Everything the migrations create is here, and nothing else. **A migration
//! that adds, renames or drops a table or a column changes this list in the
//! same commit**; `backend`'s `the_locked_list_is_what_the_migrations_create`
//! fails until it does. `cargo xtask gen-api` then hands the list to the
//! frontend (`api-client/src/locked.ts`), which draws the locks.

/// One locked table, and the columns of it that are locked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LockedTable {
    /// The schema the table is in, by name: `main` for the music's own tables.
    pub schema: &'static str,
    pub table: &'static str,
    /// Its locked columns, in the order the migrations leave them in.
    pub columns: &'static [&'static str],
}

/// Shorthand for the list below.
const fn locked(
    schema: &'static str,
    table: &'static str,
    columns: &'static [&'static str],
) -> LockedTable {
    LockedTable {
        schema,
        table,
        columns,
    }
}

/// Every locked table, with its locked columns: `main`'s first, then each other
/// schema's, by name.
pub const LOCKED_TABLES: &[LockedTable] = &[
    locked("main", "album", &["id", "title", "year", "cover"]),
    locked("main", "artist", &["id", "name"]),
    locked("main", "artist_ignored_album", &["artist", "ignored_album"]),
    locked("main", "credit", &["track", "artist", "order", "role"]),
    locked(
        "main",
        "file",
        &[
            "id", "path", "hash", "size", "format", "duration", "mtime", "added",
        ],
    ),
    locked(
        "main",
        "ignored_album",
        &["id", "title", "year", "timestamp", "reason"],
    ),
    locked("main", "play", &["track", "timestamp"]),
    locked("main", "rating", &["id", "value", "symbol", "description"]),
    locked("main", "role", &["id", "name"]),
    locked("main", "tag", &["id", "name"]),
    locked(
        "main",
        "track",
        &[
            "id",
            "file",
            "start_position",
            "end_position",
            "title",
            "album",
            "disc_number",
            "track_number",
            "rating",
        ],
    ),
    locked("main", "track_tag", &["track", "tag"]),
    locked(
        "app",
        "attachment",
        &["id", "mime", "size", "width", "height", "added"],
    ),
    locked("app", "built_in_preset_default", &["id", "is_default"]),
    locked("app", "last_scan", &["last_scan"]),
    locked("app", "playlist", &["id", "definition"]),
    locked(
        "app",
        "playlist_track",
        &["id", "playlist", "track", "position"],
    ),
    locked(
        "app",
        "preset",
        &[
            "id",
            "name",
            "base_table",
            "section",
            "definition",
            "is_default",
            "created_at",
            "modified_at",
            "filter_strategy",
        ],
    ),
    locked("app", "query", &["id", "definition"]),
    locked(
        "app",
        "source",
        &[
            "id",
            "name",
            "created_at",
            "modified_at",
            "last_play",
            "source_folder",
            "position",
            "query",
            "playlist",
        ],
    ),
    locked(
        "app",
        "source_folder",
        &["id", "name", "parent", "position"],
    ),
    locked("meta", "version", &["value"]),
    locked(
        "metadata",
        "computed_column",
        &["schema_name", "table_name", "name", "expression"],
    ),
    locked(
        "metadata",
        "contextual_query",
        &["id", "table_name", "name", "query"],
    ),
    locked(
        "metadata",
        "custom_comparison",
        &["schema_name", "table_name", "name", "expression"],
    ),
    locked(
        "metadata",
        "field",
        &[
            "schema_name",
            "table_name",
            "field",
            "visible",
            "order",
            "display",
            "sorting",
        ],
    ),
    locked(
        "metadata",
        "relationship",
        &[
            "schema_name",
            "table_name",
            "column_name",
            "target_schema_name",
            "target_table_name",
        ],
    ),
    locked(
        "metadata",
        "table",
        &[
            "schema_name",
            "table_name",
            "visible",
            "order",
            "default_text_search",
            "linked_record_comparison",
            "record_picker_sorting",
            "record_picker_display",
        ],
    ),
    locked("settings", "keybinding", &["command_id", "chord"]),
    locked("settings", "settings", &["key", "value"]),
];

/// The list's entry for a table, if it's locked.
#[must_use]
pub fn locked_table(schema: &str, table: &str) -> Option<&'static LockedTable> {
    LOCKED_TABLES
        .iter()
        .find(|t| t.schema == schema && t.table == table)
}

/// Whether a table is locked: the app relies on it, so it can't be renamed or
/// dropped. Its columns are locked one by one ([`is_column_locked`]).
#[must_use]
pub fn is_table_locked(schema: &str, table: &str) -> bool {
    locked_table(schema, table).is_some()
}

/// Whether a column is locked: the app relies on it, so it can't be renamed,
/// altered or dropped.
#[must_use]
pub fn is_column_locked(schema: &str, table: &str, column: &str) -> bool {
    locked_table(schema, table).is_some_and(|t| t.columns.contains(&column))
}

/// Whether a constraint over `columns` of a table is locked. One that covers a
/// locked column is: it's part of what the app expects of that column, and a
/// new one would hold the app's own writes to a rule it doesn't know. So is
/// the primary key of a locked table, which is what the app tells its records
/// apart by.
#[must_use]
pub fn is_constraint_locked<S: AsRef<str>>(
    schema: &str,
    table: &str,
    primary_key: bool,
    columns: &[S],
) -> bool {
    (primary_key && is_table_locked(schema, table))
        || columns
            .iter()
            .any(|column| is_column_locked(schema, table, column.as_ref()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_locked_table_locks_only_the_columns_it_lists() {
        assert!(is_table_locked("main", "track"));
        assert!(is_column_locked("main", "track", "title"));
        assert!(!is_column_locked("main", "track", "mood"));
    }

    #[test]
    fn what_isnt_listed_is_the_users() {
        assert!(!is_table_locked("main", "concert"));
        assert!(!is_column_locked("main", "concert", "id"));
        // A table of the same name in another schema is another table.
        assert!(!is_table_locked("lastfm", "track"));
        assert!(!is_column_locked("lastfm", "track", "title"));
    }

    #[test]
    fn a_constraint_is_locked_by_any_locked_column_it_covers() {
        assert!(is_constraint_locked("main", "artist", false, &["name"]));
        assert!(is_constraint_locked(
            "main",
            "track",
            false,
            &["mood", "title"]
        ));
        assert!(!is_constraint_locked("main", "track", false, &["mood"]));
        assert!(!is_constraint_locked("main", "concert", true, &["id"]));
    }

    #[test]
    fn a_locked_tables_primary_key_is_locked_whatever_it_covers() {
        assert!(is_constraint_locked("meta", "version", true, &["mine"]));
        assert!(!is_constraint_locked("meta", "version", false, &["mine"]));
    }

    #[test]
    fn no_table_or_column_is_listed_twice() {
        for (i, table) in LOCKED_TABLES.iter().enumerate() {
            assert!(
                !LOCKED_TABLES[..i]
                    .iter()
                    .any(|t| t.schema == table.schema && t.table == table.table),
                "{}.{} is listed twice",
                table.schema,
                table.table
            );
            for (j, column) in table.columns.iter().enumerate() {
                assert!(!table.columns[..j].contains(column));
            }
        }
    }
}
