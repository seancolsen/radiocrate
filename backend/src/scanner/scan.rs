use std::path::Path;
use std::time::Instant;

use duckdb::Connection;

use crate::attachments::AttachmentStore;
use tracing::info;

use super::album_covers;
use super::classify;
use super::prepare;
use super::staging;

/// Scans the collection at `collection_path` into `conn`'s database, which is kept in `db_dir`.
/// Nothing in `db_dir` is scanned, when it's within the collection (as `.radiocrate` is). New
/// albums' covers are stored with the database's attachments, in `db_dir`.
pub fn scan(
    collection_path: &Path,
    db_dir: &Path,
    conn: &Connection,
) -> Result<(), Box<dyn std::error::Error>> {
    let started = Instant::now();
    info!(collection = %collection_path.display(), "scan started");

    let existing_artists = staging::load_existing_artists(conn)?;
    let existing_files = staging::load_existing_files(conn)?;

    let mut results = classify::classify_all(collection_path, db_dir, &existing_files);

    info!(
        skipped = results.skipped.len(),
        moved = results.moved.len(),
        modified = results.modified.len(),
        new = results.new_files.len(),
        "classified collection"
    );

    classify::resolve_conflicts(&mut results);

    let mut staging_data = prepare::prepare_staging_data(&results, &existing_artists);
    let canonical_root =
        std::fs::canonicalize(collection_path).unwrap_or_else(|_| collection_path.to_path_buf());
    // Only `put`, which doesn't care about the upload limit.
    let attachments = AttachmentStore::new(db_dir, 0);
    album_covers::find_covers(&canonical_root, &attachments, &mut staging_data);

    staging::create_staging_tables(conn)?;
    staging::insert_staging_data(conn, &staging_data)?;
    staging::execute_batch(conn)?;
    staging::drop_staging_tables(conn)?;
    conn.execute_batch("CHECKPOINT;")?;

    info!(elapsed_ms = started.elapsed().as_millis(), "scan complete");
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use image::{DynamicImage, RgbImage};

    use super::scan;

    /// A collection and its database directory, removed when dropped.
    struct Library {
        collection: PathBuf,
        db_dir: PathBuf,
    }

    impl Library {
        fn new() -> Library {
            let root = std::env::temp_dir().join(format!(
                "radiocrate-scan-covers-{}-{}",
                std::process::id(),
                uuid::Uuid::new_v4()
            ));
            let collection = root.join("collection");
            fs::create_dir_all(&collection).unwrap();
            Library {
                db_dir: collection.join(".radiocrate"),
                collection,
            }
        }

        /// Copies the cover fixture `fixture` (`tests/fixtures/covers`) to `relative`.
        fn track(&self, fixture: &str, relative: &str) {
            let path = self.collection.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::copy(
                PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("tests/fixtures/covers")
                    .join(fixture),
                path,
            )
            .unwrap();
        }

        /// A `side` × `side` picture at `relative`.
        fn picture(&self, relative: &str, side: u32) {
            let path = self.collection.join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            DynamicImage::ImageRgb8(RgbImage::new(side, side))
                .save(path)
                .unwrap();
        }
    }

    impl Drop for Library {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(self.collection.parent().unwrap());
        }
    }

    /// An album's cover's width, height and type.
    type Found = Option<(i32, i32, String)>;

    /// Each album's folder (from its first track's path) and its cover.
    fn covers(conn: &duckdb::Connection) -> Vec<(String, Found)> {
        conn.prepare(
            "SELECT regexp_extract(min(f.path), '^\\./([^/]*)/', 1), \
                    any_value(pic.width), any_value(pic.height), any_value(pic.mime) \
             FROM album a JOIN track t ON t.album = a.id JOIN file f ON f.id = t.file \
             LEFT JOIN app.attachment pic ON pic.id = a.cover \
             GROUP BY a.id ORDER BY 1",
        )
        .unwrap()
        .query_map([], |row| {
            let width: Option<i32> = row.get(1)?;
            let height: Option<i32> = row.get(2)?;
            let mime: Option<String> = row.get(3)?;
            Ok((
                row.get(0)?,
                width.zip(height).zip(mime).map(|((w, h), m)| (w, h, m)),
            ))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
    }

    #[test]
    fn new_albums_get_covers_from_their_folders_or_their_tracks() {
        let library = Library::new();
        // A good folder picture; its tracks' own is never read.
        library.track("picture.flac", "Folder/01.flac");
        library.track("picture.flac", "Folder/02.flac");
        library.picture("Folder/cover.jpg", 400);
        // A small folder picture, and a larger one in the tracks.
        library.track("none.flac", "Small folder/01.flac");
        library.track("apic.mp3", "Small folder/02.mp3");
        library.picture("Small folder/folder.png", 200);
        // Through a disc folder, to the album's.
        library.track("covr.m4a", "Discs/CD1/01.m4a");
        library.picture("Discs/front.png", 500);
        // Nothing anywhere.
        library.track("none.flac", "Nothing/01.flac");
        // A picture in the collection's root is no album's.
        library.picture("cover.jpg", 600);
        library.track("none.flac", "Loose/01.flac");
        let clock = crate::clock::ClockArgs::default();
        let conn = crate::db::get_db(&library.db_dir, &clock).unwrap();

        scan(&library.collection, &library.db_dir, &conn).unwrap();

        let png = || "image/png".to_string();
        assert_eq!(
            covers(&conn),
            vec![
                ("Discs".to_string(), Some((500, 500, png()))),
                (
                    "Folder".to_string(),
                    Some((400, 400, "image/jpeg".to_string()))
                ),
                ("Loose".to_string(), None),
                ("Nothing".to_string(), None),
                (
                    "Small folder".to_string(),
                    Some((320, 320, "image/jpeg".to_string()))
                ),
            ]
        );
        // Stored as attachments, by their hash.
        let ids: Vec<String> = conn
            .prepare("SELECT cover FROM album WHERE cover IS NOT NULL")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        for id in ids {
            let content =
                fs::read(library.db_dir.join("attachments").join(&id[..2]).join(&id)).unwrap();
            assert_eq!(blake3::hash(&content).to_hex().as_str(), id);
        }

        // A rescan makes no albums, so it finds no covers.
        scan(&library.collection, &library.db_dir, &conn).unwrap();
        assert_eq!(covers(&conn).len(), 5);
    }

    #[test]
    fn albums_sharing_a_picture_share_its_attachment() {
        let library = Library::new();
        library.track("picture.flac", "One/01.flac");
        library.track("picture.flac", "Two/01.flac");
        let clock = crate::clock::ClockArgs::default();
        let conn = crate::db::get_db(&library.db_dir, &clock).unwrap();

        scan(&library.collection, &library.db_dir, &conn).unwrap();

        let (albums, covers, attachments): (i64, i64, i64) = conn
            .query_row(
                "SELECT (SELECT count(*) FROM album), \
                        (SELECT count(DISTINCT cover) FROM album), \
                        (SELECT count(*) FROM app.attachment)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!((albums, covers, attachments), (2, 1, 1));
    }
}
