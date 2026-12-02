use std::path::Path;
use std::time::Instant;

use duckdb::Connection;

use crate::attachments::AttachmentStore;
use tracing::info;

use api_schema::ScanPhase;

use super::album_covers;
use super::classify;
use super::prepare;
use super::progress::{ScanProgress, ScanSummary};
use super::staging;

/// The setting (`settings.settings`) that turns off looking for new albums' covers when it's
/// [`SKIP_ALBUM_COVERS`]: the onboarding page's "Find album covers", unchecked, writes it. Its
/// default, with no row, is to look. The frontend's catalogue of settings has it too
/// (`frontend/src/state/settings.ts`).
pub const SCAN_ALBUM_COVERS_KEY: &str = "scan_album_covers";
pub const SKIP_ALBUM_COVERS: &str = "skip";

/// Whether a scan looks for new albums' covers, by [`SCAN_ALBUM_COVERS_KEY`].
fn finds_covers(conn: &Connection) -> Result<bool, duckdb::Error> {
    let skipped: bool = conn.query_row(
        "SELECT count(*) > 0 FROM settings.settings WHERE \"key\" = ? AND \"value\" = ?",
        [SCAN_ALBUM_COVERS_KEY, SKIP_ALBUM_COVERS],
        |row| row.get(0),
    )?;
    Ok(!skipped)
}

/// Scans the collection at `collection_path` into `conn`'s database, which is kept in `db_dir`.
/// Nothing in `db_dir` is scanned, when it's within the collection (as `.radiocrate` is). New
/// albums' covers are stored with the database's attachments, in `db_dir`, unless the user has
/// turned that off ([`SCAN_ALBUM_COVERS_KEY`]). A completed scan stamps `app.last_scan`.
///
/// Reports how far along it is to `progress`, from start to finish (see [`ScanProgress`]).
pub fn scan(
    collection_path: &Path,
    db_dir: &Path,
    conn: &Connection,
    progress: &ScanProgress,
) -> Result<ScanSummary, Box<dyn std::error::Error>> {
    let outcome = scan_reporting(collection_path, db_dir, conn, progress);
    progress.finish(match &outcome {
        Ok(summary) => Ok(*summary),
        Err(e) => Err(e.to_string()),
    });
    outcome
}

fn scan_reporting(
    collection_path: &Path,
    db_dir: &Path,
    conn: &Connection,
    progress: &ScanProgress,
) -> Result<ScanSummary, Box<dyn std::error::Error>> {
    let started = Instant::now();
    let covers = finds_covers(conn)?;
    progress.start(covers);
    info!(collection = %collection_path.display(), covers, "scan started");

    let existing_artists = staging::load_existing_artists(conn)?;
    let existing_files = staging::load_existing_files(conn)?;

    let mut results = classify::classify_all(collection_path, db_dir, &existing_files, progress);

    info!(
        skipped = results.skipped.len(),
        moved = results.moved.len(),
        modified = results.modified.len(),
        new = results.new_files.len(),
        "classified collection"
    );

    classify::resolve_conflicts(&mut results);

    let mut staging_data = prepare::prepare_staging_data(&results, &existing_artists);
    if covers {
        progress.phase(ScanPhase::Covers, Some(staging_data.albums.len() as u64));
        let canonical_root = std::fs::canonicalize(collection_path)
            .unwrap_or_else(|_| collection_path.to_path_buf());
        // Only `put`, which doesn't care about the upload limit.
        let attachments = AttachmentStore::new(db_dir, 0);
        album_covers::find_covers(&canonical_root, &attachments, &mut staging_data, progress);
    }

    progress.phase(ScanPhase::Saving, None);
    staging::create_staging_tables(conn)?;
    staging::insert_staging_data(conn, &staging_data)?;
    staging::execute_batch(conn)?;
    staging::drop_staging_tables(conn)?;
    conn.execute_batch("CHECKPOINT;")?;

    let summary = ScanSummary {
        files: (results.skipped.len()
            + results.moved.len()
            + results.modified.len()
            + results.new_files.len()) as u64,
        new_tracks: staging_data.tracks.len() as u64,
        new_albums: staging_data.albums.len() as u64,
    };
    info!(
        elapsed_ms = started.elapsed().as_millis(),
        new_tracks = summary.new_tracks,
        new_albums = summary.new_albums,
        "scan complete"
    );
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use image::{DynamicImage, RgbImage};

    use super::scan;
    use crate::scanner::ScanProgress;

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

        scan(
            &library.collection,
            &library.db_dir,
            &conn,
            &ScanProgress::default(),
        )
        .unwrap();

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
        scan(
            &library.collection,
            &library.db_dir,
            &conn,
            &ScanProgress::default(),
        )
        .unwrap();
        assert_eq!(covers(&conn).len(), 5);
    }

    #[test]
    fn albums_sharing_a_picture_share_its_attachment() {
        let library = Library::new();
        library.track("picture.flac", "One/01.flac");
        library.track("picture.flac", "Two/01.flac");
        let clock = crate::clock::ClockArgs::default();
        let conn = crate::db::get_db(&library.db_dir, &clock).unwrap();

        scan(
            &library.collection,
            &library.db_dir,
            &conn,
            &ScanProgress::default(),
        )
        .unwrap();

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

    #[test]
    fn a_scan_finds_no_covers_when_the_user_has_turned_that_off() {
        let library = Library::new();
        library.track("picture.flac", "Folder/01.flac");
        library.picture("Folder/cover.jpg", 400);
        let clock = crate::clock::ClockArgs::default();
        let conn = crate::db::get_db(&library.db_dir, &clock).unwrap();
        conn.execute(
            "INSERT INTO settings.settings VALUES (?, ?)",
            [super::SCAN_ALBUM_COVERS_KEY, super::SKIP_ALBUM_COVERS],
        )
        .unwrap();
        assert!(!crate::db::has_been_scanned(&conn).unwrap());

        let progress = ScanProgress::default();
        let summary = scan(&library.collection, &library.db_dir, &conn, &progress).unwrap();

        assert_eq!((summary.new_tracks, summary.new_albums), (1, 1));
        assert_eq!(covers(&conn), vec![("Folder".to_string(), None)]);
        let reported = progress.snapshot();
        assert!(!reported.covers);
        assert_eq!(reported.phase, Some(api_schema::ScanPhase::Saving));
        assert!(crate::db::has_been_scanned(&conn).unwrap());
    }
}
