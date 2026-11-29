use std::collections::BTreeMap;

use api_schema::locked::LOCKED_TABLES;
use serde_json::json;

use super::*;

/// A fresh in-memory database with every migration applied.
fn setup() -> Connection {
    let mut conn = Connection::open_in_memory().unwrap();
    crate::db::migrate_through(&mut conn, u32::MAX);
    conn
}

/// Runs operations, given as they come over the wire, as one request.
// By value, so a test hands in the `json!` it writes.
#[allow(clippy::needless_pass_by_value)]
fn ddl(conn: &mut Connection, operations: Value) -> Result<(), String> {
    let params: DdlParams = serde_json::from_value(json!({ "operations": operations })).unwrap();
    run(conn, &params.operations)
}

/// One operation on a table of `main`.
#[allow(clippy::needless_pass_by_value)]
fn op(name: &str, table: &str, rest: Value) -> Value {
    let mut operation = json!({ "op": name, "schemaName": "main", "tableName": table });
    for (key, value) in rest.as_object().unwrap() {
        operation[key] = value.clone();
    }
    operation
}

fn text(conn: &Connection, sql: &str) -> String {
    conn.query_row(sql, [], |row| row.get(0)).unwrap()
}

fn count(conn: &Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |row| row.get(0)).unwrap()
}

/// The statement that would make a table as it now is.
fn table_sql(conn: &Connection, schema: &str, table: &str) -> String {
    text(
        conn,
        &format!(
            "SELECT sql FROM duckdb_tables() WHERE schema_name = '{schema}' AND table_name = '{table}'"
        ),
    )
}

fn has_table(conn: &Connection, table: &str) -> bool {
    count(
        conn,
        &format!(
            "SELECT count(*) FROM duckdb_tables() WHERE schema_name = 'main' AND table_name = '{table}'"
        ),
    ) == 1
}

/// A table of the user's, `concert`, with a few columns and two records.
fn concert(conn: &mut Connection) {
    ddl(
        conn,
        json!([
            op("createTable", "concert", json!({})),
            op(
                "addColumn",
                "concert",
                json!({ "columnName": "venue", "dataType": "text", "notNull": false, "default": null, "link": null })
            ),
            op(
                "addColumn",
                "concert",
                json!({ "columnName": "seats", "dataType": "integer", "notNull": true, "default": "0", "link": null })
            ),
        ]),
    )
    .unwrap();
    conn.execute_batch(
        "INSERT INTO concert (venue, seats) VALUES ('Paradiso', 1500), ('Vera', 450);",
    )
    .unwrap();
}

#[test]
fn the_locked_list_is_what_the_migrations_create() {
    let conn = setup();
    let mut stmt = conn
        .prepare(
            "SELECT schema_name, table_name, list(column_name ORDER BY column_index)::varchar \
             FROM duckdb_columns() \
             WHERE database_name = current_database() AND NOT internal \
             GROUP BY ALL",
        )
        .unwrap();
    let created: BTreeMap<(String, String), String> = stmt
        .query_map([], |row| Ok(((row.get(0)?, row.get(1)?), row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let listed: BTreeMap<(String, String), String> = LOCKED_TABLES
        .iter()
        .map(|t| {
            (
                (t.schema.to_string(), t.table.to_string()),
                format!("[{}]", t.columns.join(", ")),
            )
        })
        .collect();
    assert_eq!(
        listed, created,
        "api_schema::locked::LOCKED_TABLES (left) has to list every table and column the \
         migrations create (right), and nothing else. Update it, then run `cargo xtask gen-api`."
    );
}

#[test]
fn a_new_table_has_an_id_to_tell_its_records_apart_by() {
    let mut conn = setup();
    ddl(&mut conn, json!([op("createTable", "concert", json!({}))])).unwrap();
    assert_eq!(
        table_sql(&conn, "main", "concert"),
        "CREATE TABLE concert(id UUID DEFAULT(uuid()) PRIMARY KEY);"
    );
    // A second of the same name is refused, in the app's words.
    let err = ddl(&mut conn, json!([op("createTable", "concert", json!({}))])).unwrap_err();
    assert_eq!(err, "There's a table concert already.");
}

#[test]
fn a_table_is_made_in_another_schema_when_asked() {
    let mut conn = setup();
    ddl(
        &mut conn,
        json!([{ "op": "createTable", "schemaName": "app", "tableName": "note" }]),
    )
    .unwrap();
    assert_eq!(
        count(
            &conn,
            "SELECT count(*) FROM duckdb_tables() WHERE schema_name = 'app' AND table_name = 'note'"
        ),
        1
    );
    let err = ddl(
        &mut conn,
        json!([{ "op": "createTable", "schemaName": "nowhere", "tableName": "note" }]),
    )
    .unwrap_err();
    assert_eq!(err, "There's no schema nowhere.");
}

#[test]
fn a_name_has_to_be_one_a_query_can_say() {
    let mut conn = setup();
    for name in ["", "two words", "1st", "semi;colon", "quo\"te", "/app/x"] {
        let err = ddl(&mut conn, json!([op("createTable", name, json!({}))])).unwrap_err();
        assert!(
            err.contains("can't be the name of a table"),
            "{name}: {err}"
        );
    }
    concert(&mut conn);
    let err = ddl(
        &mut conn,
        json!([op(
            "renameColumn",
            "concert",
            json!({ "columnName": "venue", "newName": "the venue" })
        )]),
    )
    .unwrap_err();
    assert!(err.contains("can't be the name of a column"), "{err}");
}

#[test]
fn the_users_own_table_is_renamed_and_dropped() {
    let mut conn = setup();
    concert(&mut conn);
    ddl(
        &mut conn,
        json!([op("renameTable", "concert", json!({ "newName": "gig" }))]),
    )
    .unwrap();
    assert!(!has_table(&conn, "concert"));
    assert_eq!(count(&conn, "SELECT count(*) FROM gig"), 2);

    let err = ddl(
        &mut conn,
        json!([op("renameTable", "gig", json!({ "newName": "track" }))]),
    )
    .unwrap_err();
    assert_eq!(err, "There's a table track already.");

    ddl(&mut conn, json!([op("dropTable", "gig", json!({}))])).unwrap();
    assert!(!has_table(&conn, "gig"));
    let err = ddl(&mut conn, json!([op("dropTable", "gig", json!({}))])).unwrap_err();
    assert_eq!(err, "There's no table gig.");
}

#[test]
fn a_locked_table_is_neither_renamed_nor_dropped() {
    let mut conn = setup();
    let err = ddl(
        &mut conn,
        json!([op("renameTable", "track", json!({ "newName": "song" }))]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "RadioCrate relies on the table track, so it can't be renamed or deleted."
    );
    let err = ddl(&mut conn, json!([op("dropTable", "track", json!({}))])).unwrap_err();
    assert!(
        err.contains("RadioCrate relies on the table track"),
        "{err}"
    );
    let err = ddl(
        &mut conn,
        json!([{ "op": "dropTable", "schemaName": "app", "tableName": "preset" }]),
    )
    .unwrap_err();
    assert!(
        err.contains("RadioCrate relies on the table app.preset"),
        "{err}"
    );
    assert!(has_table(&conn, "track"));
}

#[test]
fn a_locked_column_isnt_changed_in_any_way() {
    let mut conn = setup();
    let attempts = [
        op(
            "renameColumn",
            "track",
            json!({ "columnName": "title", "newName": "name" }),
        ),
        op("dropColumn", "track", json!({ "columnName": "title" })),
        op(
            "setColumnType",
            "track",
            json!({ "columnName": "title", "dataType": "integer" }),
        ),
        op(
            "setColumnNotNull",
            "track",
            json!({ "columnName": "title", "notNull": false }),
        ),
        op(
            "setColumnDefault",
            "track",
            json!({ "columnName": "title", "default": "'x'" }),
        ),
        op(
            "setColumnLink",
            "track",
            json!({ "columnName": "album", "link": null }),
        ),
    ];
    let before = table_sql(&conn, "main", "track");
    for attempt in attempts {
        let err = ddl(&mut conn, json!([attempt])).unwrap_err();
        assert!(
            err.starts_with("RadioCrate relies on the column"),
            "{attempt}: {err}"
        );
    }
    assert_eq!(table_sql(&conn, "main", "track"), before);
    assert_eq!(
        count(
            &conn,
            "SELECT count(*) FROM metadata.relationship WHERE table_name = 'track' AND column_name = 'album'"
        ),
        1
    );
}

#[test]
fn a_column_added_to_a_locked_table_is_the_users_to_change() {
    let mut conn = setup();
    ddl(
        &mut conn,
        json!([
            op(
                "addColumn",
                "track",
                json!({ "columnName": "mood", "dataType": "text", "notNull": false, "default": null, "link": null })
            ),
            op(
                "renameColumn",
                "track",
                json!({ "columnName": "mood", "newName": "feeling" })
            ),
            op(
                "setColumnType",
                "track",
                json!({ "columnName": "feeling", "dataType": "integer" })
            ),
            op(
                "setColumnDefault",
                "track",
                json!({ "columnName": "feeling", "default": "3" })
            ),
            op(
                "setColumnNotNull",
                "track",
                json!({ "columnName": "feeling", "notNull": true })
            ),
        ]),
    )
    .unwrap();
    assert!(
        table_sql(&conn, "main", "track").ends_with("feeling INTEGER DEFAULT(3) NOT NULL);"),
        "{}",
        table_sql(&conn, "main", "track")
    );
    ddl(
        &mut conn,
        json!([op(
            "dropColumn",
            "track",
            json!({ "columnName": "feeling" })
        )]),
    )
    .unwrap();
    assert!(!table_sql(&conn, "main", "track").contains("feeling"));
}

#[test]
fn a_required_column_of_a_locked_table_keeps_a_default() {
    let mut conn = setup();
    let err = ddl(
        &mut conn,
        json!([op(
            "addColumn",
            "track",
            json!({ "columnName": "mood", "dataType": "text", "notNull": true, "default": null, "link": null })
        )]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "RadioCrate adds records to track without a value for mood, so a required column there \
         needs a default."
    );
    ddl(
        &mut conn,
        json!([op(
            "addColumn",
            "track",
            json!({ "columnName": "mood", "dataType": "text", "notNull": true, "default": "'calm'", "link": null })
        )]),
    )
    .unwrap();
    // Taking the default away would leave the app's inserts with nothing to put there.
    let err = ddl(
        &mut conn,
        json!([op(
            "setColumnDefault",
            "track",
            json!({ "columnName": "mood", "default": null })
        )]),
    )
    .unwrap_err();
    assert!(err.contains("needs a default"), "{err}");
    // Nor can a nullable column with no default be made required.
    ddl(
        &mut conn,
        json!([op(
            "addColumn",
            "track",
            json!({ "columnName": "note", "dataType": "text", "notNull": false, "default": null, "link": null })
        )]),
    )
    .unwrap();
    let err = ddl(
        &mut conn,
        json!([op(
            "setColumnNotNull",
            "track",
            json!({ "columnName": "note", "notNull": true })
        )]),
    )
    .unwrap_err();
    assert!(err.contains("needs a default"), "{err}");
    // The user's own table is theirs to hold to whatever they like.
    ddl(
        &mut conn,
        json!([
            op("createTable", "concert", json!({})),
            op(
                "addColumn",
                "concert",
                json!({ "columnName": "venue", "dataType": "text", "notNull": true, "default": null, "link": null })
            ),
        ]),
    )
    .unwrap();
}

#[test]
fn a_required_column_needs_a_default_for_the_records_already_there() {
    let mut conn = setup();
    concert(&mut conn);
    let err = ddl(
        &mut conn,
        json!([op(
            "addColumn",
            "concert",
            json!({ "columnName": "city", "dataType": "text", "notNull": true, "default": null, "link": null })
        )]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "concert has records already, so a required column needs a default for them."
    );
    conn.execute_batch("INSERT INTO concert (venue) VALUES (NULL)")
        .unwrap();
    let err = ddl(
        &mut conn,
        json!([op(
            "setColumnNotNull",
            "concert",
            json!({ "columnName": "venue", "notNull": true })
        )]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "1 record of concert has no venue, so it can't be required yet."
    );
}

#[test]
fn a_type_is_checked_and_spelled_as_the_catalog_spells_it() {
    let mut conn = setup();
    concert(&mut conn);
    ddl(
        &mut conn,
        json!([
            op(
                "addColumn",
                "concert",
                json!({ "columnName": "price", "dataType": " decimal(8, 2) ", "notNull": false, "default": null, "link": null })
            ),
            op(
                "addColumn",
                "concert",
                json!({ "columnName": "acts", "dataType": "text[]", "notNull": false, "default": null, "link": null })
            ),
        ]),
    )
    .unwrap();
    let sql = table_sql(&conn, "main", "concert");
    assert!(sql.contains("price DECIMAL(8,2)"), "{sql}");
    assert!(sql.contains("acts VARCHAR[]"), "{sql}");

    let err = ddl(
        &mut conn,
        json!([op(
            "addColumn",
            "concert",
            json!({ "columnName": "x", "dataType": "wibble", "notNull": false, "default": null, "link": null })
        )]),
    )
    .unwrap_err();
    assert_eq!(err, "\"wibble\" isn't a type DuckDB has.");
}

#[test]
fn nothing_typed_as_a_type_or_a_default_runs_as_a_statement_of_its_own() {
    let mut conn = setup();
    concert(&mut conn);
    let attempts = [
        json!({ "columnName": "x", "dataType": "integer); DROP TABLE main.track; --", "notNull": false, "default": null, "link": null }),
        json!({ "columnName": "x", "dataType": "integer; DROP TABLE main.track", "notNull": false, "default": null, "link": null }),
        json!({ "columnName": "x", "dataType": "integer", "notNull": false, "default": "0; DROP TABLE main.track", "link": null }),
        json!({ "columnName": "x", "dataType": "integer", "notNull": false, "default": "';'; DROP TABLE main.track", "link": null }),
    ];
    for attempt in attempts {
        let result = ddl(
            &mut conn,
            json!([op("addColumn", "concert", attempt.clone())]),
        );
        assert!(result.is_err(), "{attempt}");
        assert!(has_table(&conn, "track"), "{attempt}");
        assert!(!table_sql(&conn, "main", "concert").contains(" x "));
    }
}

#[test]
fn a_columns_type_changes_with_what_it_holds() {
    let mut conn = setup();
    concert(&mut conn);
    ddl(
        &mut conn,
        json!([op(
            "setColumnType",
            "concert",
            json!({ "columnName": "seats", "dataType": "text" })
        )]),
    )
    .unwrap();
    assert_eq!(
        text(
            &conn,
            "SELECT string_agg(seats, ',' ORDER BY seats) FROM concert"
        ),
        "1500,450"
    );
    // What can't be cast fails the change, and says which column.
    let err = ddl(
        &mut conn,
        json!([op(
            "setColumnType",
            "concert",
            json!({ "columnName": "venue", "dataType": "integer" })
        )]),
    )
    .unwrap_err();
    assert!(
        err.starts_with("venue couldn't be changed to INTEGER: Conversion Error"),
        "{err}"
    );
}

#[test]
fn a_keyed_columns_type_changes_by_making_the_table_anew() {
    let mut conn = setup();
    concert(&mut conn);
    ddl(
        &mut conn,
        json!([
            op(
                "addConstraint",
                "concert",
                json!({ "kind": "unique", "columns": ["seats"] })
            ),
            op(
                "setColumnType",
                "concert",
                json!({ "columnName": "seats", "dataType": "bigint" })
            ),
        ]),
    )
    .unwrap();
    assert_eq!(
        table_sql(&conn, "main", "concert"),
        "CREATE TABLE concert(id UUID DEFAULT(uuid()), venue VARCHAR, \
         seats BIGINT DEFAULT(0) NOT NULL, PRIMARY KEY(id), UNIQUE(seats));"
    );
    assert_eq!(count(&conn, "SELECT sum(seats) FROM concert"), 1950);
    assert!(!has_table(&conn, "concert__radiocrate_rebuild"));
}

#[test]
fn a_constraint_on_the_users_columns_is_added_and_dropped() {
    let mut conn = setup();
    concert(&mut conn);
    ddl(
        &mut conn,
        json!([op(
            "addConstraint",
            "concert",
            json!({ "kind": "unique", "columns": ["venue", "seats"] })
        )]),
    )
    .unwrap();
    assert!(table_sql(&conn, "main", "concert").contains("UNIQUE(venue, seats)"));
    let err = ddl(
        &mut conn,
        json!([op(
            "addConstraint",
            "concert",
            json!({ "kind": "unique", "columns": ["venue", "seats"] })
        )]),
    )
    .unwrap_err();
    assert_eq!(err, "concert has that constraint already.");

    ddl(
        &mut conn,
        json!([op(
            "dropConstraint",
            "concert",
            json!({ "kind": "unique", "columns": ["venue", "seats"] })
        )]),
    )
    .unwrap();
    // The table is as it was before the constraint, with its records.
    assert_eq!(
        table_sql(&conn, "main", "concert"),
        "CREATE TABLE concert(id UUID DEFAULT(uuid()), venue VARCHAR, \
         seats INTEGER DEFAULT(0) NOT NULL, PRIMARY KEY(id));"
    );
    assert_eq!(count(&conn, "SELECT count(*) FROM concert"), 2);

    let err = ddl(
        &mut conn,
        json!([op(
            "dropConstraint",
            "concert",
            json!({ "kind": "unique", "columns": ["venue"] })
        )]),
    )
    .unwrap_err();
    assert_eq!(err, "concert has no such constraint.");
}

#[test]
fn a_unique_constraint_is_refused_while_records_share_a_value() {
    let mut conn = setup();
    concert(&mut conn);
    conn.execute_batch("INSERT INTO concert (venue, seats) VALUES ('Vera', 1)")
        .unwrap();
    let err = ddl(
        &mut conn,
        json!([op(
            "addConstraint",
            "concert",
            json!({ "kind": "unique", "columns": ["venue"] })
        )]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "Some records of concert have the same venue, so it can't be unique yet."
    );
}

#[test]
fn a_tables_primary_key_is_dropped_and_set_again() {
    let mut conn = setup();
    concert(&mut conn);
    ddl(
        &mut conn,
        json!([
            op(
                "dropConstraint",
                "concert",
                json!({ "kind": "primaryKey", "columns": ["id"] })
            ),
            op(
                "addConstraint",
                "concert",
                json!({ "kind": "primaryKey", "columns": ["venue", "seats"] })
            ),
        ]),
    )
    .unwrap();
    let sql = table_sql(&conn, "main", "concert");
    assert!(sql.contains("PRIMARY KEY(venue, seats)"), "{sql}");
    let err = ddl(
        &mut conn,
        json!([op(
            "addConstraint",
            "concert",
            json!({ "kind": "primaryKey", "columns": ["id"] })
        )]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "concert has a primary key already (venue, seats). Remove it first."
    );
}

#[test]
fn a_constraint_that_covers_a_locked_column_is_locked() {
    let mut conn = setup();
    let attempts = [
        op(
            "addConstraint",
            "track",
            json!({ "kind": "unique", "columns": ["title"] }),
        ),
        op(
            "dropConstraint",
            "artist",
            json!({ "kind": "unique", "columns": ["name"] }),
        ),
        op(
            "dropConstraint",
            "credit",
            json!({ "kind": "primaryKey", "columns": ["track", "artist"] }),
        ),
    ];
    for attempt in attempts {
        let err = ddl(&mut conn, json!([attempt])).unwrap_err();
        assert!(
            err.starts_with("RadioCrate relies on the column"),
            "{attempt}: {err}"
        );
    }
    // `meta.version` has no key, and isn't given one: a locked table's key is the app's.
    conn.execute_batch("ALTER TABLE meta.version ADD COLUMN mine INTEGER")
        .unwrap();
    let err = ddl(
        &mut conn,
        json!([{
            "op": "addConstraint", "schemaName": "meta", "tableName": "version",
            "kind": "primaryKey", "columns": ["mine"]
        }]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "RadioCrate relies on the table meta.version, so its primary key can't be changed."
    );
}

#[test]
fn a_constraint_on_the_users_column_of_a_locked_table_is_theirs() {
    let mut conn = setup();
    conn.execute_batch(
        "INSERT INTO file (id, path, hash, size, format, duration, mtime, added) VALUES \
           (uuid(), 'a.flac', 'h', 1, 'flac', INTERVAL 1 SECOND, 0, now()::timestamp);
         INSERT INTO track (id, file, title) SELECT uuid(), id, 'One' FROM file;",
    )
    .unwrap();
    ddl(
        &mut conn,
        json!([
            op(
                "addColumn",
                "file",
                json!({ "columnName": "barcode", "dataType": "text", "notNull": false, "default": null, "link": null })
            ),
            op(
                "addConstraint",
                "file",
                json!({ "kind": "unique", "columns": ["barcode"] })
            ),
        ]),
    )
    .unwrap();
    assert!(table_sql(&conn, "main", "file").contains("UNIQUE(barcode)"));
    // Dropping it makes the table anew: everything else about it is as it was, and so are its
    // records. Its enum column keeps its values, spelled out.
    ddl(
        &mut conn,
        json!([op(
            "dropConstraint",
            "file",
            json!({ "kind": "unique", "columns": ["barcode"] })
        )]),
    )
    .unwrap();
    let sql = table_sql(&conn, "main", "file");
    assert!(
        sql.starts_with("CREATE TABLE file(id UUID, path VARCHAR NOT NULL, hash BLOB NOT NULL, size UINTEGER NOT NULL, format ENUM('aac', "),
        "{sql}"
    );
    assert!(
        sql.ends_with("NOT NULL, duration INTERVAL NOT NULL, mtime BIGINT NOT NULL, added TIMESTAMP NOT NULL, barcode VARCHAR, PRIMARY KEY(id), UNIQUE(path));"),
        "{sql}"
    );
    assert_eq!(
        text(&conn, "SELECT path || ':' || format::varchar FROM file"),
        "a.flac:flac"
    );
    // The app's own inserts still go in.
    conn.execute_batch(
        "INSERT INTO file (id, path, hash, size, format, duration, mtime, added) VALUES \
           (uuid(), 'b.mp3', 'h', 1, 'mp3', INTERVAL 1 SECOND, 0, now()::timestamp);",
    )
    .unwrap();
}

#[test]
fn a_column_goes_with_the_unique_constraint_on_it_alone() {
    let mut conn = setup();
    concert(&mut conn);
    ddl(
        &mut conn,
        json!([
            op(
                "addConstraint",
                "concert",
                json!({ "kind": "unique", "columns": ["venue"] })
            ),
            op("dropColumn", "concert", json!({ "columnName": "venue" })),
        ]),
    )
    .unwrap();
    assert_eq!(
        table_sql(&conn, "main", "concert"),
        "CREATE TABLE concert(id UUID DEFAULT(uuid()), seats INTEGER DEFAULT(0) NOT NULL, PRIMARY KEY(id));"
    );
    assert_eq!(count(&conn, "SELECT sum(seats) FROM concert"), 1950);
}

#[test]
fn a_column_before_a_keyed_one_is_dropped_all_the_same() {
    let mut conn = setup();
    // As a DuckDB client might have made it: the key isn't the first column.
    conn.execute_batch(
        "CREATE TABLE venue (note TEXT, code INTEGER PRIMARY KEY, city TEXT);
         INSERT INTO venue VALUES ('x', 1, 'Utrecht');",
    )
    .unwrap();
    ddl(
        &mut conn,
        json!([op("dropColumn", "venue", json!({ "columnName": "note" }))]),
    )
    .unwrap();
    assert_eq!(
        table_sql(&conn, "main", "venue"),
        "CREATE TABLE venue(code INTEGER, city VARCHAR, PRIMARY KEY(code));"
    );
    assert_eq!(
        text(&conn, "SELECT city FROM venue WHERE code = 1"),
        "Utrecht"
    );
    // A column before the keyed one changes type where it is.
    conn.execute_batch("ALTER TABLE venue ADD COLUMN late INTEGER; CREATE TABLE early (note TEXT, code INTEGER PRIMARY KEY);")
        .unwrap();
    ddl(
        &mut conn,
        json!([op(
            "setColumnType",
            "early",
            json!({ "columnName": "note", "dataType": "integer" })
        )]),
    )
    .unwrap();
    assert_eq!(
        table_sql(&conn, "main", "early"),
        "CREATE TABLE early(note INTEGER, code INTEGER PRIMARY KEY);"
    );
}

#[test]
fn a_column_a_wider_constraint_covers_stays_until_the_constraint_goes() {
    let mut conn = setup();
    concert(&mut conn);
    let err = ddl(
        &mut conn,
        json!([op("dropColumn", "concert", json!({ "columnName": "id" }))]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "id is part of the primary key (id) on concert. Remove that first."
    );
    ddl(
        &mut conn,
        json!([op(
            "addConstraint",
            "concert",
            json!({ "kind": "unique", "columns": ["venue", "seats"] })
        )]),
    )
    .unwrap();
    let err = ddl(
        &mut conn,
        json!([op(
            "dropColumn",
            "concert",
            json!({ "columnName": "venue" })
        )]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "venue is part of the unique constraint (venue, seats) on concert. Remove that first."
    );
}

#[test]
fn a_tables_last_column_isnt_dropped() {
    let mut conn = setup();
    conn.execute_batch("CREATE TABLE lone (x INTEGER)").unwrap();
    let err = ddl(
        &mut conn,
        json!([op("dropColumn", "lone", json!({ "columnName": "x" }))]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "x is the only column lone has. Delete the table instead."
    );
}

#[test]
fn a_table_with_an_index_is_altered_around_it() {
    let mut conn = setup();
    // `app.preset` has an index made on it, which DuckDB alters no table under.
    ddl(
        &mut conn,
        json!([
            {
                "op": "addColumn", "schemaName": "app", "tableName": "preset",
                "columnName": "color", "dataType": "text", "notNull": false,
                "default": null, "link": null
            },
            {
                "op": "addConstraint", "schemaName": "app", "tableName": "preset",
                "kind": "unique", "columns": ["color"]
            },
            {
                "op": "dropConstraint", "schemaName": "app", "tableName": "preset",
                "kind": "unique", "columns": ["color"]
            },
            {
                "op": "renameColumn", "schemaName": "app", "tableName": "preset",
                "columnName": "color", "newName": "colour"
            },
        ]),
    )
    .unwrap();
    let sql = table_sql(&conn, "app", "preset");
    assert!(sql.contains("colour VARCHAR, PRIMARY KEY(id));"), "{sql}");
    assert!(!sql.contains("UNIQUE"), "{sql}");
    assert_eq!(
        count(
            &conn,
            "SELECT count(*) FROM duckdb_indexes() WHERE index_name = 'preset_single_default'"
        ),
        1
    );
    // The index still does its job: one default sort to a table (one the app's
    // own default presets leave alone).
    conn.execute_batch(
        "INSERT INTO app.preset (id, name, base_table, section, definition, is_default, created_at, modified_at) \
         VALUES (uuid(), 'a', 'mine', 'sort', '', true, now()::timestamp, now()::timestamp);",
    )
    .unwrap();
    assert!(
        conn.execute_batch(
            "INSERT INTO app.preset (id, name, base_table, section, definition, is_default, created_at, modified_at) \
             VALUES (uuid(), 'b', 'mine', 'sort', '', true, now()::timestamp, now()::timestamp);",
        )
        .is_err()
    );
}

#[test]
fn an_index_the_change_would_break_fails_it() {
    let mut conn = setup();
    concert(&mut conn);
    conn.execute_batch("CREATE INDEX concert_venue ON concert (venue)")
        .unwrap();
    let err = ddl(
        &mut conn,
        json!([op(
            "dropColumn",
            "concert",
            json!({ "columnName": "venue" })
        )]),
    )
    .unwrap_err();
    assert!(
        err.starts_with("concert has an index (concert_venue) that this change would break"),
        "{err}"
    );
    let err = ddl(
        &mut conn,
        json!([op("renameTable", "concert", json!({ "newName": "gig" }))]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "concert has an index (concert_venue), which has to be dropped before the table can be \
         renamed."
    );
    // Nothing was changed, and the index is where it was.
    assert!(table_sql(&conn, "main", "concert").contains("venue VARCHAR"));
    assert_eq!(
        count(
            &conn,
            "SELECT count(*) FROM duckdb_indexes() WHERE index_name = 'concert_venue'"
        ),
        1
    );
}

#[test]
fn one_refusal_undoes_the_whole_request() {
    let mut conn = setup();
    let err = ddl(
        &mut conn,
        json!([
            op("createTable", "concert", json!({})),
            op(
                "addColumn",
                "concert",
                json!({ "columnName": "venue", "dataType": "text", "notNull": false, "default": null, "link": null })
            ),
            op("dropTable", "track", json!({})),
        ]),
    )
    .unwrap_err();
    assert!(
        err.contains("RadioCrate relies on the table track"),
        "{err}"
    );
    assert!(!has_table(&conn, "concert"));
}

/// The rows of `metadata.relationship`, as `table.column>target`.
fn relationships(conn: &Connection, table: &str) -> String {
    conn.query_row(
        "SELECT coalesce(string_agg(table_name || '.' || column_name || '>' || target_table_name, \
           ',' ORDER BY table_name, column_name), '') \
         FROM metadata.relationship WHERE ? IN (table_name, target_table_name)",
        [table],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn a_linked_column_takes_the_type_of_the_key_it_holds() {
    let mut conn = setup();
    concert(&mut conn);
    ddl(
        &mut conn,
        json!([op(
            "addColumn",
            "concert",
            json!({
                "columnName": "headliner", "dataType": null, "notNull": false, "default": null,
                "link": { "schemaName": "main", "tableName": "artist" }
            })
        )]),
    )
    .unwrap();
    assert!(table_sql(&conn, "main", "concert").contains("headliner UUID"));
    assert_eq!(relationships(&conn, "concert"), "concert.headliner>artist");
    // The introspection the frontend and the DML API read sees the link.
    let json = text(&conn, introspection::introspection_sql());
    let schema = introspection::Schema::parse(&json).unwrap();
    assert_eq!(
        schema.link("concert", "headliner").unwrap().to_table,
        "artist"
    );

    // A table with no single key has nothing for a link to hold.
    let err = ddl(
        &mut conn,
        json!([op(
            "addColumn",
            "concert",
            json!({
                "columnName": "credit", "dataType": null, "notNull": false, "default": null,
                "link": { "schemaName": "main", "tableName": "credit" }
            })
        )]),
    )
    .unwrap_err();
    assert!(
        err.starts_with("credit has no single-column primary key"),
        "{err}"
    );
}

#[test]
fn a_link_is_declared_on_a_column_of_the_keys_type_and_taken_away() {
    let mut conn = setup();
    concert(&mut conn);
    let err = ddl(
        &mut conn,
        json!([op(
            "setColumnLink",
            "concert",
            json!({ "columnName": "venue", "link": { "schemaName": "main", "tableName": "artist" } })
        )]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "venue is VARCHAR, and the key of artist is UUID. A link holds a key, so the two have to \
         be the same type."
    );
    ddl(
        &mut conn,
        json!([
            op(
                "addColumn",
                "concert",
                json!({ "columnName": "act", "dataType": "uuid", "notNull": false, "default": null, "link": null })
            ),
            op(
                "setColumnLink",
                "concert",
                json!({ "columnName": "act", "link": { "schemaName": "main", "tableName": "artist" } })
            ),
        ]),
    )
    .unwrap();
    assert_eq!(relationships(&conn, "concert"), "concert.act>artist");
    // While it links, its type is the key's.
    let err = ddl(
        &mut conn,
        json!([op(
            "setColumnType",
            "concert",
            json!({ "columnName": "act", "dataType": "text" })
        )]),
    )
    .unwrap_err();
    assert!(err.contains("Remove the link first"), "{err}");
    // Pointing it elsewhere replaces the link.
    ddl(
        &mut conn,
        json!([op(
            "setColumnLink",
            "concert",
            json!({ "columnName": "act", "link": { "schemaName": "main", "tableName": "album" } })
        )]),
    )
    .unwrap();
    assert_eq!(relationships(&conn, "concert"), "concert.act>album");
    ddl(
        &mut conn,
        json!([op(
            "setColumnLink",
            "concert",
            json!({ "columnName": "act", "link": null })
        )]),
    )
    .unwrap();
    assert_eq!(relationships(&conn, "concert"), "");
}

#[test]
fn a_key_others_link_to_stays_as_it_is() {
    let mut conn = setup();
    concert(&mut conn);
    ddl(
        &mut conn,
        json!([
            op("createTable", "ticket", json!({})),
            op(
                "addColumn",
                "ticket",
                json!({
                    "columnName": "concert", "dataType": null, "notNull": false, "default": null,
                    "link": { "schemaName": "main", "tableName": "concert" }
                })
            ),
        ]),
    )
    .unwrap();
    let err = ddl(
        &mut conn,
        json!([op(
            "setColumnType",
            "concert",
            json!({ "columnName": "id", "dataType": "text" })
        )]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "ticket.concert links to concert by id, so its type has to stay as it is."
    );
    let err = ddl(
        &mut conn,
        json!([op(
            "dropConstraint",
            "concert",
            json!({ "kind": "primaryKey", "columns": ["id"] })
        )]),
    )
    .unwrap_err();
    assert_eq!(
        err,
        "ticket.concert links to concert by its primary key. Remove that link first."
    );
}

/// The rows of `metadata.field`, as `table:field`.
fn fields(conn: &Connection) -> String {
    text(
        conn,
        "SELECT coalesce(string_agg(table_name || ':' || field::varchar, ' | ' \
           ORDER BY table_name, field::varchar), '') \
         FROM metadata.field WHERE table_name IN ('concert', 'gig', 'artist') \
           AND (table_name <> 'artist' OR union_tag(field) = 'multi_link' \
             AND union_extract(field, 'multi_link').related_table_name IN ('concert', 'gig'))",
    )
}

/// `concert`, linked to `artist`, with something kept about it in every table that names a
/// table or a column.
fn customized_concert(conn: &mut Connection) {
    concert(conn);
    ddl(
        conn,
        json!([op(
            "addColumn",
            "concert",
            json!({
                "columnName": "act", "dataType": null, "notNull": false, "default": null,
                "link": { "schemaName": "main", "tableName": "artist" }
            })
        )]),
    )
    .unwrap();
    conn.execute_batch(
        "INSERT INTO metadata.field (schema_name, table_name, field, visible) VALUES
           ('main', 'concert', union_value(column_name := 'act'), false),
           ('main', 'concert', union_value(column_name := 'venue'), false),
           ('main', 'artist', union_value(multi_link :=
              {'related_table_name': 'concert', 'fk_column_name': 'act'}), false);
         INSERT INTO metadata.\"table\" (schema_name, table_name, visible) VALUES ('main', 'concert', false);
         INSERT INTO metadata.computed_column VALUES ('main', 'concert', 'full', 'seats');
         INSERT INTO metadata.custom_comparison VALUES ('main', 'concert', 'big', 'seats:>@x');
         INSERT INTO metadata.contextual_query (id, table_name, name, query) VALUES
           ('00000000-0000-0000-0000-0000000000c1', 'concert', 'same venue', '{}');
         INSERT INTO metadata.field (schema_name, table_name, field, visible) VALUES
           ('main', 'concert', union_value(contextual_query :=
              '00000000-0000-0000-0000-0000000000c1'::uuid), false);
         INSERT INTO app.preset (id, name, base_table, section, definition, created_at, modified_at) VALUES
           (uuid(), 'Big', 'concert', 'filter', 'seats:>1000', now()::timestamp, now()::timestamp);",
    )
    .unwrap();
}

#[test]
fn renaming_a_column_carries_what_the_app_keeps_about_it() {
    let mut conn = setup();
    customized_concert(&mut conn);
    ddl(
        &mut conn,
        json!([op(
            "renameColumn",
            "concert",
            json!({ "columnName": "act", "newName": "headliner" })
        )]),
    )
    .unwrap();
    assert_eq!(relationships(&conn, "concert"), "concert.headliner>artist");
    assert_eq!(
        fields(&conn),
        "artist:{'related_table_name': concert, 'fk_column_name': headliner} | \
         concert:00000000-0000-0000-0000-0000000000c1 | concert:headliner | concert:venue"
    );
}

#[test]
fn dropping_a_column_takes_what_the_app_keeps_about_it() {
    let mut conn = setup();
    customized_concert(&mut conn);
    ddl(
        &mut conn,
        json!([op("dropColumn", "concert", json!({ "columnName": "act" }))]),
    )
    .unwrap();
    assert_eq!(relationships(&conn, "concert"), "");
    assert_eq!(
        fields(&conn),
        "concert:00000000-0000-0000-0000-0000000000c1 | concert:venue"
    );
}

#[test]
fn renaming_a_table_carries_what_the_app_keeps_about_it() {
    let mut conn = setup();
    customized_concert(&mut conn);
    // Something links to it, too.
    ddl(
        &mut conn,
        json!([
            op("createTable", "ticket", json!({})),
            op(
                "addColumn",
                "ticket",
                json!({
                    "columnName": "concert", "dataType": null, "notNull": false, "default": null,
                    "link": { "schemaName": "main", "tableName": "concert" }
                })
            ),
            op("renameTable", "concert", json!({ "newName": "gig" })),
        ]),
    )
    .unwrap();
    assert_eq!(
        relationships(&conn, "gig"),
        "gig.act>artist,ticket.concert>gig"
    );
    assert_eq!(relationships(&conn, "concert"), "");
    assert_eq!(
        fields(&conn),
        "artist:{'related_table_name': gig, 'fk_column_name': act} | \
         gig:00000000-0000-0000-0000-0000000000c1 | gig:act | gig:venue"
    );
    for (table, column) in [
        ("metadata.\"table\"", "table_name"),
        ("metadata.computed_column", "table_name"),
        ("metadata.custom_comparison", "table_name"),
        ("metadata.contextual_query", "table_name"),
        ("app.preset", "base_table"),
    ] {
        assert_eq!(
            count(
                &conn,
                &format!("SELECT count(*) FROM {table} WHERE {column} = 'gig'")
            ),
            1,
            "{table}"
        );
        assert_eq!(
            count(
                &conn,
                &format!("SELECT count(*) FROM {table} WHERE {column} = 'concert'")
            ),
            0,
            "{table}"
        );
    }
    // The link the renamed table is the target of still resolves.
    let json = text(&conn, introspection::introspection_sql());
    let schema = introspection::Schema::parse(&json).unwrap();
    assert_eq!(schema.link("ticket", "concert").unwrap().to_table, "gig");
}

#[test]
fn dropping_a_table_takes_what_the_app_keeps_about_it_but_its_presets() {
    let mut conn = setup();
    customized_concert(&mut conn);
    ddl(&mut conn, json!([op("dropTable", "concert", json!({}))])).unwrap();
    assert_eq!(relationships(&conn, "concert"), "");
    assert_eq!(fields(&conn), "");
    for table in [
        "metadata.\"table\"",
        "metadata.computed_column",
        "metadata.custom_comparison",
        "metadata.contextual_query",
    ] {
        assert_eq!(
            count(
                &conn,
                &format!("SELECT count(*) FROM {table} WHERE table_name = 'concert'")
            ),
            0,
            "{table}"
        );
    }
    assert_eq!(
        count(
            &conn,
            "SELECT count(*) FROM app.preset WHERE base_table = 'concert'"
        ),
        1
    );
}

#[test]
fn a_table_of_another_schema_is_kept_apart_from_one_of_the_same_name() {
    let mut conn = setup();
    customized_concert(&mut conn);
    conn.execute_batch(
        "CREATE SCHEMA lastfm;
         CREATE TABLE lastfm.concert (id UUID PRIMARY KEY, venue TEXT);
         INSERT INTO metadata.\"table\" (schema_name, table_name, visible) VALUES ('lastfm', 'concert', false);
         INSERT INTO app.preset (id, name, base_table, section, definition, created_at, modified_at) VALUES
           (uuid(), 'Theirs', '/lastfm/concert', 'filter', '', now()::timestamp, now()::timestamp);",
    )
    .unwrap();
    ddl(
        &mut conn,
        json!([{
            "op": "renameTable", "schemaName": "lastfm", "tableName": "concert", "newName": "gig"
        }]),
    )
    .unwrap();
    assert!(has_table(&conn, "concert"));
    assert_eq!(
        text(
            &conn,
            "SELECT string_agg(schema_name || '.' || table_name, ',' ORDER BY schema_name) \
             FROM metadata.\"table\" WHERE table_name IN ('concert', 'gig')"
        ),
        "lastfm.gig,main.concert"
    );
    assert_eq!(
        text(
            &conn,
            "SELECT string_agg(base_table, ',' ORDER BY base_table) FROM app.preset \
             WHERE name IN ('Big', 'Theirs')"
        ),
        "/lastfm/gig,concert"
    );
    // `main.concert`'s fields, and its contextual query, are still its own.
    assert!(fields(&conn).contains("concert:venue"));
}

/// The `multi_link` fields of `metadata.field` that list a `scrobble` table's records, as
/// `schema.table:related_table_name.fk_column_name`.
fn scrobble_fields(conn: &Connection) -> String {
    text(
        conn,
        "SELECT coalesce(string_agg(schema_name || '.' || table_name || ':' \
             || union_extract(field, 'multi_link').related_table_name || '.' \
             || union_extract(field, 'multi_link').fk_column_name, \
           ' | ' ORDER BY schema_name, table_name, field::varchar), '') \
         FROM metadata.field WHERE union_tag(field) = 'multi_link' \
           AND union_extract(field, 'multi_link').related_table_name \
             IN ('scrobble', '/lastfm/scrobble', '/lastfm/listen')",
    )
}

/// A user's table in a schema of their own, `lastfm.scrobble`, linked to `main.track` and to
/// `lastfm.member`, whose forms list it (`/lastfm/scrobble`). `main` has a `scrobble` of its own,
/// linked to `track` too, which none of what's done to the other may touch.
fn scrobbles(conn: &mut Connection) {
    conn.execute_batch("CREATE SCHEMA lastfm;").unwrap();
    let link = |schema: &str, table: &str| {
        json!({
            "columnName": table, "dataType": null, "notNull": false, "default": null,
            "link": { "schemaName": schema, "tableName": table }
        })
    };
    let lastfm = |name: &str, table: &str, rest: Value| {
        let mut operation = op(name, table, rest);
        operation["schemaName"] = json!("lastfm");
        operation
    };
    ddl(
        conn,
        json!([
            lastfm("createTable", "member", json!({})),
            lastfm("createTable", "scrobble", json!({})),
            lastfm("addColumn", "scrobble", link("main", "track")),
            lastfm("addColumn", "scrobble", link("lastfm", "member")),
            op("createTable", "scrobble", json!({})),
            op("addColumn", "scrobble", link("main", "track")),
        ]),
    )
    .unwrap();
    conn.execute_batch(
        "INSERT INTO metadata.field (schema_name, table_name, field, visible) VALUES
           ('main', 'track', union_value(multi_link :=
              {'related_table_name': '/lastfm/scrobble', 'fk_column_name': 'track'}), false),
           ('lastfm', 'member', union_value(multi_link :=
              {'related_table_name': '/lastfm/scrobble', 'fk_column_name': 'member'}), false),
           ('main', 'track', union_value(multi_link :=
              {'related_table_name': 'scrobble', 'fk_column_name': 'track'}), false);",
    )
    .unwrap();
}

#[test]
fn renaming_a_link_column_in_another_schema_carries_the_fields_listing_by_it() {
    let mut conn = setup();
    scrobbles(&mut conn);
    ddl(
        &mut conn,
        json!([{
            "op": "renameColumn", "schemaName": "lastfm", "tableName": "scrobble",
            "columnName": "track", "newName": "song"
        }]),
    )
    .unwrap();
    assert_eq!(
        scrobble_fields(&conn),
        "lastfm.member:/lastfm/scrobble.member | main.track:/lastfm/scrobble.song | \
         main.track:scrobble.track"
    );
}

#[test]
fn renaming_a_table_in_another_schema_carries_the_fields_listing_it() {
    let mut conn = setup();
    scrobbles(&mut conn);
    ddl(
        &mut conn,
        json!([{
            "op": "renameTable", "schemaName": "lastfm", "tableName": "scrobble", "newName": "listen"
        }]),
    )
    .unwrap();
    assert_eq!(
        scrobble_fields(&conn),
        "lastfm.member:/lastfm/listen.member | main.track:/lastfm/listen.track | \
         main.track:scrobble.track"
    );
}

#[test]
fn dropping_a_table_in_another_schema_takes_the_fields_listing_it() {
    let mut conn = setup();
    scrobbles(&mut conn);
    ddl(
        &mut conn,
        json!([{ "op": "dropTable", "schemaName": "lastfm", "tableName": "scrobble" }]),
    )
    .unwrap();
    assert_eq!(scrobble_fields(&conn), "main.track:scrobble.track");
}

#[test]
fn dropping_a_link_column_in_another_schema_takes_the_fields_listing_by_it() {
    let mut conn = setup();
    scrobbles(&mut conn);
    ddl(
        &mut conn,
        json!([{
            "op": "dropColumn", "schemaName": "lastfm", "tableName": "scrobble",
            "columnName": "track"
        }]),
    )
    .unwrap();
    assert_eq!(
        scrobble_fields(&conn),
        "lastfm.member:/lastfm/scrobble.member | main.track:scrobble.track"
    );
}

#[test]
fn each_operation_announces_the_lists_it_rewrites() {
    let parse = |operations: Value| -> Vec<Topic> {
        let params: DdlParams =
            serde_json::from_value(json!({ "operations": operations })).unwrap();
        topics_of(&params.operations)
    };
    assert_eq!(parse(json!([])), vec![]);
    assert_eq!(
        parse(json!([op("createTable", "concert", json!({}))])),
        vec![Topic::Schema]
    );
    assert_eq!(
        parse(json!([op(
            "renameColumn",
            "concert",
            json!({ "columnName": "a", "newName": "b" })
        )])),
        vec![Topic::FieldMetadata, Topic::Schema]
    );
    assert_eq!(
        parse(json!([op("dropTable", "concert", json!({}))])),
        vec![
            Topic::FieldMetadata,
            Topic::TableSettings,
            Topic::ComputedColumns,
            Topic::CustomComparisons,
            Topic::ContextualQueries,
            Topic::Schema
        ]
    );
    assert_eq!(
        parse(json!([op(
            "renameTable",
            "concert",
            json!({ "newName": "gig" })
        )])),
        vec![
            Topic::Presets,
            Topic::FieldMetadata,
            Topic::TableSettings,
            Topic::ComputedColumns,
            Topic::CustomComparisons,
            Topic::ContextualQueries,
            Topic::Schema
        ]
    );
}

#[test]
fn a_generated_column_comes_through_a_rebuild() {
    let mut conn = setup();
    conn.execute_batch(
        "CREATE TABLE venue (code INTEGER, twice INTEGER GENERATED ALWAYS AS (code * 2), \
           city TEXT UNIQUE, CHECK (code > 0));
         INSERT INTO venue (code, city) VALUES (4, 'Utrecht');",
    )
    .unwrap();
    ddl(
        &mut conn,
        json!([op(
            "dropConstraint",
            "venue",
            json!({ "kind": "unique", "columns": ["city"] })
        )]),
    )
    .unwrap();
    assert_eq!(count(&conn, "SELECT twice FROM venue"), 8);
    let sql = table_sql(&conn, "main", "venue");
    assert!(sql.contains("CHECK((code > 0))"), "{sql}");
    assert!(!sql.contains("UNIQUE"), "{sql}");
}
