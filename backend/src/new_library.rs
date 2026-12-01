//! What a new library starts with beyond its schema: saved queries of its
//! tracks, albums and artists in the explorer, so there's something to open
//! before the user has made anything.
//!
//! Everything else a new library is set up with (its presets, the record
//! editor's fields, the tables' order and record pickers, the contextual
//! queries) is the frontend's code, built in rather than stored
//! (`frontend/src/query/builtIns/`, specs/2026-12-built-in-defaults). Saved
//! queries are the user's documents, not settings: they're moved, renamed and
//! deleted like any other, so they're written once, as a new library's first
//! write, and from then on they're the user's. What a release changes about
//! them is what they show, which they show through the built-in presets they
//! name.
//!
//! [`crate::db::get_db`] runs [`seed_new_library`] only on a database it has
//! just created, so an existing library never gets these again.

use duckdb::Connection;

/// One saved query and the source that lists it in the explorer, both with
/// fixed ids. The definition names its table's default built-in presets, as a
/// new query on that table gets them (a frontend test holds them to that:
/// `builtIns/builtIns.test.ts`).
struct SavedQuery {
    source_id: &'static str,
    query_id: &'static str,
    name: &'static str,
    definition: &'static str,
}

const SAVED_QUERIES: &[SavedQuery] = &[
    SavedQuery {
        source_id: "d71f68f3-21d9-48a5-b22e-85df3573c774",
        query_id: "bafb2a66-f062-445b-906b-4349e13c107e",
        name: "Tracks",
        definition: r#"{"base":"track","filter":{"custom":"","presets":[]},"sort":{"preset":"builtin:track/sort/artist-album-year"},"display":{"preset":"builtin:track/display/basic"}}"#,
    },
    SavedQuery {
        source_id: "f66e39b4-3ea1-44f1-8d47-8798dcdd9f1c",
        query_id: "598cf1e7-2966-4982-88ef-9030474b83a1",
        name: "Albums",
        definition: r#"{"base":"album","filter":{"custom":"","presets":[]},"sort":{"preset":"builtin:album/sort/artist-year"},"display":{"preset":"builtin:album/display/basic"}}"#,
    },
    SavedQuery {
        source_id: "c49c83bb-5d81-4cf0-b040-e6a668b55a25",
        query_id: "8af59b39-e734-4cdc-86e6-6ec3ab01c994",
        name: "Artists",
        definition: r#"{"base":"artist","filter":{"custom":"","presets":[]},"sort":{"preset":"builtin:artist/sort/name"},"display":{"preset":"builtin:artist/display/basic"}}"#,
    },
];

/// Writes a new library's saved queries, in the explorer's top level in the
/// order above, all in one transaction.
pub(crate) fn seed_new_library(conn: &mut Connection) -> Result<(), duckdb::Error> {
    let tx = conn.transaction()?;
    for (position, query) in SAVED_QUERIES.iter().enumerate() {
        tx.execute(
            "INSERT INTO app.query (id, definition) VALUES (?::uuid, ?)",
            duckdb::params![query.query_id, query.definition],
        )?;
        tx.execute(
            "INSERT INTO app.source \
             (id, name, created_at, modified_at, last_play, source_folder, position, query) \
             VALUES (?::uuid, ?, now()::timestamp_s, now()::timestamp_s, now()::timestamp_s, \
             NULL, ?, ?::uuid)",
            duckdb::params![
                query.source_id,
                query.name,
                i32::try_from(position).unwrap_or(i32::MAX),
                query.query_id
            ],
        )?;
    }
    tx.commit()
}
