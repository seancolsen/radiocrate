use std::fs;
use std::path::{Path, PathBuf};

use image::{DynamicImage, RgbImage};

use super::*;

/// One of the audio files `tests/fixtures/covers/make_fixtures.py` makes. Their front covers are
/// 320 px JPEGs, back covers 640 px, and `small.flac`'s cover 200 px.
fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/covers")
        .join(name)
}

fn side(cover: Option<Cover>) -> Option<(u32, &'static str)> {
    cover.map(|c| {
        assert_eq!(c.width, c.height, "the fixtures' pictures are square");
        (c.width, c.mime)
    })
}

#[test]
fn every_kind_of_embedded_front_cover_is_found() {
    for name in [
        // A native PICTURE block.
        "picture.flac",
        // FLAC with an ID3v2 tag stuck on the front.
        "id3-before-flac.flac",
        // FLAC's picture as a base64 METADATA_BLOCK_PICTURE comment, and the legacy COVERART.
        "vorbis-comment-picture.flac",
        "coverart.flac",
        // Ogg Vorbis and Opus: METADATA_BLOCK_PICTURE.
        "picture.ogg",
        "picture.opus",
        // MP3: ID3v2's APIC, and an APE tag's `Cover Art (Front)` (a name, a null, the picture).
        "apic.mp3",
        "ape.mp3",
        // WAV and AIFF: an ID3 chunk.
        "id3-chunk.wav",
        "id3-chunk.aiff",
        // A CMYK progressive JPEG.
        "cmyk-progressive.flac",
    ] {
        let cover = in_tags(&fixture(name));
        assert_eq!(side(cover), Some((320, "image/jpeg")), "{name}");
    }
    // MP4's `covr` atom, a PNG by its type code.
    assert_eq!(
        side(in_tags(&fixture("covr.m4a"))),
        Some((320, "image/png"))
    );
}

#[test]
fn the_front_cover_is_taken_over_a_larger_back_cover() {
    assert_eq!(
        side(in_tags(&fixture("back-and-front.flac"))),
        Some((320, "image/jpeg"))
    );
    assert_eq!(side(in_tags(&fixture("back-only.flac"))), None);
}

#[test]
fn what_isnt_a_picture_thumbnails_can_be_made_of_is_passed_over() {
    // A URL, under the type `-->`.
    assert_eq!(side(in_tags(&fixture("url.flac"))), None);
    // A PNG declaring 50,000 × 50,000 pixels.
    assert_eq!(side(in_tags(&fixture("bomb.flac"))), None);
    // A PICTURE block claiming 16 MiB it doesn't have.
    assert_eq!(side(in_tags(&fixture("lying-length.flac"))), None);
    assert_eq!(side(in_tags(&fixture("none.flac"))), None);
}

#[test]
fn a_file_that_isnt_audio_has_no_pictures() {
    let dir = Scratch::new("not-audio");
    let path = dir.write("track.flac", b"this isn't FLAC at all");
    assert!(in_tags(&path).is_none());
    let path = dir.write("empty.mp3", b"");
    assert!(in_tags(&path).is_none());
    assert!(in_tags(&dir.0.join("missing.flac")).is_none());
}

/// A folder of its own for one test, removed when dropped.
struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str) -> Scratch {
        let dir = std::env::temp_dir().join(format!(
            "radiocrate-covers-{}-{name}-{}",
            std::process::id(),
            uuid::Uuid::new_v4()
        ));
        fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }

    fn write(&self, name: &str, bytes: &[u8]) -> PathBuf {
        let path = self.0.join(name);
        fs::write(&path, bytes).unwrap();
        path
    }

    /// A `width` × `height` picture named `name`, encoded as its extension says.
    fn picture(&self, name: &str, width: u32, height: u32) -> PathBuf {
        let path = self.0.join(name);
        DynamicImage::ImageRgb8(RgbImage::new(width, height))
            .save(&path)
            .unwrap();
        path
    }

    fn copy(&self, fixture_name: &str, name: &str) -> PathBuf {
        let path = self.0.join(name);
        fs::copy(fixture(fixture_name), &path).unwrap();
        path
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn found(cover: Option<Cover>) -> Option<(u32, u32, Source)> {
    cover.map(|c| (c.width, c.height, c.source))
}

#[test]
fn the_best_named_good_picture_in_the_folder_is_the_cover() {
    let dir = Scratch::new("names");
    dir.picture("back.jpg", 1000, 1000);
    dir.picture("cd1.png", 900, 900);
    dir.picture("scan 01.jpg", 800, 800);
    dir.picture("front.png", 600, 500);
    dir.write("notes.txt", b"not a picture");
    assert_eq!(found(in_folder(&dir.0)), Some((600, 500, Source::Folder)));

    // `cover` beats `front`; a picture named for nothing in particular comes last.
    dir.picture("cover.jpg", 400, 400);
    assert_eq!(found(in_folder(&dir.0)), Some((400, 400, Source::Folder)));
}

#[test]
fn a_small_cover_doesnt_end_the_search_through_the_folder() {
    let dir = Scratch::new("small");
    dir.picture("cover.jpg", 200, 200);
    dir.picture("AlbumArt_Large.jpg", 500, 500);
    assert_eq!(found(in_folder(&dir.0)), Some((500, 500, Source::Folder)));

    // With nothing good, the largest of the small ones.
    let dir = Scratch::new("all-small");
    dir.picture("cover.jpg", 120, 120);
    dir.picture("folder.png", 250, 250);
    assert_eq!(found(in_folder(&dir.0)), Some((250, 250, Source::Folder)));
}

#[test]
fn a_picture_file_that_isnt_one_is_passed_over() {
    let dir = Scratch::new("liars");
    dir.write("cover.jpg", b"<html>not a picture</html>");
    dir.write("front.png", &[]);
    dir.picture("folder.jpg", 350, 350);
    assert_eq!(found(in_folder(&dir.0)), Some((350, 350, Source::Folder)));
}

fn tracks(paths: &[PathBuf]) -> impl Iterator<Item = &Path> {
    paths.iter().map(PathBuf::as_path)
}

#[test]
fn a_good_folder_picture_spares_reading_the_tracks() {
    let dir = Scratch::new("good-folder");
    dir.picture("cover.jpg", 300, 300);
    // A track that would fail the test if it were read.
    let poison = PathBuf::from("/nonexistent/would-panic-if-read.flac");
    let mut read = 0;
    let cover = find(
        Some(&dir.0),
        std::iter::once(poison.as_path()).inspect(|_| read += 1),
        Channels::ALL,
    );
    assert_eq!(found(cover), Some((300, 300, Source::Folder)));
    assert_eq!(read, 0);
}

#[test]
fn the_tracks_are_read_until_one_has_a_picture() {
    let dir = Scratch::new("tracks");
    let paths = vec![
        dir.copy("none.flac", "01.flac"),
        dir.copy("picture.flac", "02.flac"),
        dir.copy("back-and-front.flac", "03.flac"),
    ];
    let mut read = 0;
    let cover = find(
        Some(&dir.0),
        tracks(&paths).inspect(|_| read += 1),
        Channels::ALL,
    );
    assert_eq!(found(cover), Some((320, 320, Source::Tags)));
    assert_eq!(read, 2, "the third track wasn't needed");
}

#[test]
fn a_small_folder_picture_gives_way_to_a_larger_embedded_one() {
    let dir = Scratch::new("small-folder");
    dir.picture("cover.jpg", 250, 250);
    let paths = vec![dir.copy("picture.flac", "01.flac")];
    assert_eq!(
        found(find(Some(&dir.0), tracks(&paths), Channels::ALL)),
        Some((320, 320, Source::Tags))
    );

    // But not to a smaller one.
    let paths = vec![dir.copy("small.flac", "02.flac")];
    assert_eq!(
        found(find(Some(&dir.0), tracks(&paths), Channels::ALL)),
        Some((250, 250, Source::Folder))
    );
}

#[test]
fn only_the_channels_asked_for_are_searched() {
    let dir = Scratch::new("channels");
    dir.picture("cover.jpg", 400, 400);
    let paths = vec![dir.copy("picture.flac", "01.flac")];
    let folder_only = Channels {
        folder: true,
        tags: false,
    };
    let tags_only = Channels {
        folder: false,
        tags: true,
    };
    assert_eq!(
        found(find(Some(&dir.0), tracks(&paths), folder_only)),
        Some((400, 400, Source::Folder))
    );
    assert_eq!(
        found(find(Some(&dir.0), tracks(&paths), tags_only)),
        Some((320, 320, Source::Tags))
    );
    // No folder of its own: the tracks alone.
    assert_eq!(
        found(find(None, tracks(&paths), Channels::ALL)),
        Some((320, 320, Source::Tags))
    );
}

mod find_for_album {
    use api_schema::{AlbumFindCoverParams, CoverSource};

    use super::*;

    fn album_cover(state: &crate::server::AppState) -> (String, Option<String>) {
        state.read(|conn| {
            conn.query_row("SELECT id::text, cover FROM album", [], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .unwrap()
        })
    }

    #[test]
    fn the_cover_found_where_asked_replaces_the_albums() {
        let collection = Scratch::new("find-for-album");
        let album = collection.0.join("Album");
        fs::create_dir_all(&album).unwrap();
        fs::copy(fixture("picture.flac"), album.join("01.flac")).unwrap();
        let db_dir = collection.0.join(".radiocrate");
        let conn = crate::db::get_db(&db_dir, &crate::clock::ClockArgs::default()).unwrap();
        crate::scanner::scan(
            &collection.0,
            &db_dir,
            &conn,
            &crate::scanner::ScanProgress::default(),
        )
        .unwrap();
        let state = crate::server::app_state(
            conn,
            collection.0.clone(),
            db_dir,
            100_000_000,
            "test".into(),
            "test".into(),
        );
        let (album_id, scanned) = album_cover(&state);
        assert!(scanned.is_some(), "the scan found the embedded cover");
        DynamicImage::ImageRgb8(RgbImage::new(400, 400))
            .save(album.join("cover.png"))
            .unwrap();
        let ask = |folder, track_metadata| AlbumFindCoverParams {
            album_id: album_id.clone(),
            folder,
            track_metadata,
        };

        // The folder's picture, which the scan never looked at, is good: it ends the search.
        let found = find_for_album(&state, None, &ask(true, true)).unwrap();
        let cover = found.cover.unwrap();
        assert_eq!((cover.width, cover.height), (Some(400), Some(400)));
        assert_eq!(found.source, Some(CoverSource::Folder));
        assert!(!found.unchanged);
        assert_eq!(album_cover(&state).1, Some(cover.id.clone()));

        // Again: the same.
        let again = find_for_album(&state, None, &ask(true, false)).unwrap();
        assert!(again.unchanged);

        // The tracks alone: the embedded one, back.
        let found = find_for_album(&state, None, &ask(false, true)).unwrap();
        assert_eq!(found.source, Some(CoverSource::TrackMetadata));
        assert_eq!(found.cover.map(|c| c.id), scanned.clone());
        assert_eq!(album_cover(&state).1, scanned);

        // Nowhere: nothing found, and the album keeps its cover.
        let found = find_for_album(&state, None, &ask(false, false)).unwrap();
        assert_eq!(found.cover, None);
        assert_eq!(album_cover(&state).1, scanned);

        // No such album.
        let mut missing = ask(true, true);
        missing.album_id = uuid::Uuid::new_v4().to_string();
        assert!(find_for_album(&state, None, &missing).is_err());
    }
}
