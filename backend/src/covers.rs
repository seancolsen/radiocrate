//! Album covers: a picture for an album, found in its folder or embedded in its tracks' tags.
//!
//! The scanner looks for one for each album it makes, and "Find cover art" for the albums the
//! user picks. Either way the search goes:
//!
//! 1. **The folder.** The pictures in the album's folder, best named first (`cover`, `front`,
//!    `folder`, …; never `back`, `cd`, `booklet` and the like). The first that's at least
//!    [`GOOD_SIDE`] pixels on its shorter side ends the search.
//! 2. **The tracks' tags,** when the folder had nothing that good. The tracks are read one at a
//!    time until one has a picture (a front cover first, else one of no particular kind), and no
//!    further: an album's tracks nearly always carry the same one. The larger of it and the
//!    folder's small picture is the cover.
//!
//! **Files are untrusted.** Nothing here decodes a picture: its type is sniffed from its first
//! bytes (only the types thumbnails can be made of are taken), and its size read from its header,
//! under the `thumbnails` crate's limits, so a picture declaring an enormous size is refused before
//! anything is allocated for it. A folder's picture over [`MAX_PICTURE_BYTES`] is passed over
//! unread. Tags are read by lofty, which checks every length a file declares against its
//! allocation limit (16 MiB); a panic in it is caught, as the scanner catches symphonia's.

use std::cmp::Reverse;
use std::fs;
use std::io::Read as _;
use std::path::{Path, PathBuf};

use api_schema::{AlbumFindCoverParams, CoverSource, FoundCover};
use duckdb::OptionalExt as _;
use lofty::config::{ParseOptions, ParsingMode};
use lofty::file::{AudioFile, FileType, TaggedFileExt};
use lofty::picture::{APE_PICTURE_TYPES, Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::ItemValue;
use tracing::{debug, warn};

use crate::attachments::{self, SNIFF_LEN, sniff};
use crate::server::AppState;

/// A picture at least this many pixels on its shorter side is good enough to end the search.
pub const GOOD_SIDE: u32 = 300;

/// The largest picture file taken from a folder. Larger is passed over without being read.
const MAX_PICTURE_BYTES: u64 = 64 * 1024 * 1024;

/// The extensions of the files in a folder looked at for a cover.
const PICTURE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp", "gif", "bmp", "tif", "tiff"];

/// Words in a picture's file name that say it isn't the front cover. A word of the name that
/// starts with one of these rules it out (`cd1`, `backcover`).
const NOT_THE_FRONT: &[&str] = &[
    "back", "booklet", "cd", "disc", "disk", "inlay", "inner", "inside", "label", "matrix", "obi",
    "rear", "spine", "tray", "artist",
];

/// Where to look for a cover.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Channels {
    /// The pictures in the album's folder.
    pub folder: bool,
    /// The pictures embedded in its tracks' tags.
    pub tags: bool,
}

impl Channels {
    pub const ALL: Channels = Channels {
        folder: true,
        tags: true,
    };
}

/// Where a cover was found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    Folder,
    Tags,
}

/// A picture found for an album.
#[derive(Clone)]
pub struct Cover {
    pub content: Vec<u8>,
    /// Its type, as sniffed from its content.
    pub mime: &'static str,
    pub width: u32,
    pub height: u32,
    pub source: Source,
}

impl std::fmt::Debug for Cover {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Cover")
            .field("bytes", &self.content.len())
            .field("mime", &self.mime)
            .field("width", &self.width)
            .field("height", &self.height)
            .field("source", &self.source)
            .finish()
    }
}

impl Cover {
    /// Whether it's large enough to end the search.
    #[must_use]
    pub fn is_good(&self) -> bool {
        self.width.min(self.height) >= GOOD_SIDE
    }

    fn pixels(&self) -> u64 {
        u64::from(self.width) * u64::from(self.height)
    }
}

/// The cover for an album whose folder is `folder` (`None` when it has none of its own: its tracks
/// are loose in the collection's root, say) and whose tracks are `tracks`, looking where
/// `channels` say. See the module's docs for the order.
pub fn find<'a>(
    folder: Option<&Path>,
    tracks: impl IntoIterator<Item = &'a Path>,
    channels: Channels,
) -> Option<Cover> {
    let from_folder = folder.filter(|_| channels.folder).and_then(in_folder);
    if from_folder.as_ref().is_some_and(Cover::is_good) || !channels.tags {
        return from_folder;
    }
    let from_tags = tracks.into_iter().find_map(in_tags);
    match (from_folder, from_tags) {
        (Some(folder), Some(tags)) => Some(if tags.pixels() > folder.pixels() {
            tags
        } else {
            folder
        }),
        (folder, tags) => folder.or(tags),
    }
}

// --- The folder ------------------------------------------------------------------------------

/// The cover among the pictures in `dir`: the first, best named first, that's good; else the
/// largest.
#[must_use]
pub fn in_folder(dir: &Path) -> Option<Cover> {
    let mut candidates: Vec<(u8, String, PathBuf)> = fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let extension = path.extension()?.to_str()?.to_ascii_lowercase();
            if !PICTURE_EXTENSIONS.contains(&extension.as_str()) {
                return None;
            }
            let name = path.file_stem()?.to_str()?.to_lowercase();
            let rank = name_rank(&name)?;
            path.is_file().then_some((rank, name, path))
        })
        .collect();
    candidates.sort();

    let mut largest: Option<(PathBuf, &'static str, u32, u32)> = None;
    for (_, _, path) in candidates {
        let Some((mime, width, height)) = inspect_file(&path) else {
            continue;
        };
        if width.min(height) >= GOOD_SIDE {
            return read_folder_picture(&path, mime, width, height);
        }
        if largest.as_ref().is_none_or(|(_, _, w, h)| {
            u64::from(width) * u64::from(height) > u64::from(*w) * u64::from(*h)
        }) {
            largest = Some((path, mime, width, height));
        }
    }
    let (path, mime, width, height) = largest?;
    read_folder_picture(&path, mime, width, height)
}

/// How likely a picture named `name` (its file name without the extension, in lower case) is the
/// front cover: 0 is likeliest. `None` for a name that says it's something else.
fn name_rank(name: &str) -> Option<u8> {
    let rules_out = name
        .split(|c: char| !c.is_alphanumeric())
        .any(|word| NOT_THE_FRONT.iter().any(|not| word.starts_with(not)));
    if rules_out {
        None
    } else if matches!(name, "cover" | "front" | "folder") {
        Some(0)
    } else if ["cover", "front", "folder", "albumart", "album"]
        .iter()
        .any(|prefix| name.starts_with(prefix))
    {
        Some(1)
    } else {
        Some(2)
    }
}

/// The type and size of the picture file at `path`, from its first bytes and its header, if it's
/// one a cover can be.
fn inspect_file(path: &Path) -> Option<(&'static str, u32, u32)> {
    let size = fs::metadata(path).ok()?.len();
    if size == 0 || size > MAX_PICTURE_BYTES {
        return None;
    }
    let mut first = Vec::with_capacity(SNIFF_LEN);
    fs::File::open(path)
        .ok()?
        .take(SNIFF_LEN as u64)
        .read_to_end(&mut first)
        .ok()?;
    let mime = sniff(&first)?;
    let format = thumbnails::decodable(mime)?;
    match thumbnails::dimensions(path, format) {
        Ok((width, height)) if width > 0 && height > 0 => Some((mime, width, height)),
        Ok(_) => None,
        Err(e) => {
            debug!(path = %path.display(), "passed over a picture: {e}");
            None
        }
    }
}

/// The picture at `path`, read in whole, as [`inspect_file`] found it. `None` if it changed in
/// between.
fn read_folder_picture(path: &Path, mime: &'static str, width: u32, height: u32) -> Option<Cover> {
    let mut content = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(MAX_PICTURE_BYTES + 1)
        .read_to_end(&mut content)
        .ok()?;
    let (sniffed, w, h) = inspect(&content)?;
    (sniffed == mime && (w, h) == (width, height)).then_some(Cover {
        content,
        mime,
        width,
        height,
        source: Source::Folder,
    })
}

// --- Tags ------------------------------------------------------------------------------------

/// The picture embedded in the tags of the audio file at `path` that's likeliest its album's
/// front cover, if any: a front cover, else one of no particular kind (as an MP4 `covr` is);
/// the largest, among several of a kind.
pub fn in_tags(path: &Path) -> Option<Cover> {
    let read = std::panic::catch_unwind(|| embedded_pictures(path));
    let pictures = match read {
        Ok(Ok(pictures)) => pictures,
        Ok(Err(e)) => {
            debug!(path = %path.display(), "couldn't read a file's pictures: {e}");
            return None;
        }
        Err(_) => {
            warn!(path = %path.display(), "panic while reading a file's pictures; skipping them");
            return None;
        }
    };
    pictures
        .into_iter()
        .filter_map(|picture| {
            let rank = kind_rank(picture.pic_type())?;
            let (mime, width, height) = inspect(picture.data())?;
            Some((
                rank,
                Cover {
                    content: picture.into_data(),
                    mime,
                    width,
                    height,
                    source: Source::Tags,
                },
            ))
        })
        .min_by_key(|(rank, cover)| (*rank, Reverse(cover.pixels())))
        .map(|(_, cover)| cover)
}

/// How likely an embedded picture of the kind `kind` is the front cover: 0 is likeliest. `None`
/// for one that's something else: the back, the disc, the artist.
fn kind_rank(kind: PictureType) -> Option<u8> {
    match kind {
        PictureType::CoverFront => Some(0),
        PictureType::Other | PictureType::Undefined(_) => Some(1),
        _ => None,
    }
}

/// Every picture in the tags of the audio file at `path`. Its audio isn't read.
fn embedded_pictures(path: &Path) -> lofty::error::Result<Vec<Picture>> {
    let options = ParseOptions::new()
        .read_properties(false)
        .parsing_mode(ParsingMode::Relaxed);
    // By its content, not its extension: a `.flac` beginning with an ID3v2 tag is still FLAC.
    let probe = Probe::open(path)?.options(options).guess_file_type()?;
    let file_type = probe.file_type();
    let tagged = probe.read()?;
    let mut pictures: Vec<Picture> = tagged
        .tags()
        .iter()
        .flat_map(|tag| tag.pictures().iter().cloned())
        .collect();
    // An APE tag's pictures are binary items, which lofty's tags in general don't carry over.
    if matches!(
        file_type,
        Some(FileType::Mpeg | FileType::Ape | FileType::WavPack)
    ) {
        pictures.extend(ape_pictures(path, file_type, options)?);
    }
    Ok(pictures)
}

/// The pictures in the APE tag of the file at `path`, of the type `file_type`: binary items
/// named for their kind (`Cover Art (Front)`), holding a file name, a null byte, then the picture.
fn ape_pictures(
    path: &Path,
    file_type: Option<FileType>,
    options: ParseOptions,
) -> lofty::error::Result<Vec<Picture>> {
    let mut file = fs::File::open(path)?;
    let tag = match file_type {
        Some(FileType::Mpeg) => lofty::mpeg::MpegFile::read_from(&mut file, options)?
            .ape()
            .cloned(),
        Some(FileType::Ape) => lofty::ape::ApeFile::read_from(&mut file, options)?
            .ape()
            .cloned(),
        Some(FileType::WavPack) => lofty::wavpack::WavPackFile::read_from(&mut file, options)?
            .ape()
            .cloned(),
        _ => None,
    };
    let Some(tag) = tag else {
        return Ok(Vec::new());
    };
    Ok(APE_PICTURE_TYPES
        .iter()
        .filter_map(|key| match tag.get(key)?.value() {
            ItemValue::Binary(bytes) => Picture::from_ape_bytes(key, bytes).ok(),
            _ => None,
        })
        .collect())
}

// --- Pictures --------------------------------------------------------------------------------

/// The type and size of the picture `content`, from its first bytes and its header, if it's one a
/// cover can be: one thumbnails can be made of, of a size under their limits. Content that isn't a
/// picture at all (a URL, as a picture of the type `-->` holds) isn't.
fn inspect(content: &[u8]) -> Option<(&'static str, u32, u32)> {
    let mime = sniff(&content[..content.len().min(SNIFF_LEN)])?;
    let format = thumbnails::decodable(mime)?;
    match thumbnails::dimensions_of(content, format) {
        Ok((width, height)) if width > 0 && height > 0 => Some((mime, width, height)),
        Ok(_) => None,
        Err(e) => {
            debug!("passed over an embedded picture: {e}");
            None
        }
    }
}

// --- "Find cover art" -------------------------------------------------------------------------

/// `album.find_cover`: looks for a cover for one album where `params` say, and if one is found,
/// stores it and makes it the album's, replacing what it had. The album's tracks are read under
/// the connection's lock, the folder and the files after it's let go.
pub(crate) fn find_for_album(
    state: &AppState,
    origin: Option<&str>,
    params: &AlbumFindCoverParams,
) -> Result<FoundCover, String> {
    let (paths, current) = state.read(|conn| album_files(conn, &params.album_id))?;
    let root =
        fs::canonicalize(&state.collection_path).unwrap_or_else(|_| state.collection_path.clone());
    let folder = album_folder(&paths).map(|folder| on_disk(&folder.to_string_lossy(), &root));
    let tracks: Vec<PathBuf> = paths.iter().map(|path| on_disk(path, &root)).collect();
    let channels = Channels {
        folder: params.folder,
        tags: params.track_metadata,
    };
    let Some(cover) = find(
        folder.as_deref(),
        tracks.iter().map(PathBuf::as_path),
        channels,
    ) else {
        return Ok(FoundCover {
            cover: None,
            source: None,
            unchanged: false,
        });
    };
    let id = state
        .attachments
        .put(&cover.content)
        .map_err(|e| format!("couldn't store the cover: {e}"))?;
    let unchanged = current.as_deref() == Some(id.as_str());
    let row = state.write(origin, &[], |conn| {
        let row = attachments::record(
            conn,
            &id,
            cover.mime,
            cover.content.len() as u64,
            Some((
                i32::try_from(cover.width).map_err(|e| e.to_string())?,
                i32::try_from(cover.height).map_err(|e| e.to_string())?,
            )),
        )?;
        conn.execute(
            "UPDATE main.album SET cover = ? WHERE id = TRY_CAST(? AS UUID)",
            duckdb::params![id, params.album_id],
        )
        .map_err(|e| format!("couldn't set the album's cover: {e}"))?;
        Ok(row)
    })?;
    Ok(FoundCover {
        cover: Some(row),
        source: Some(match cover.source {
            Source::Folder => CoverSource::Folder,
            Source::Tags => CoverSource::TrackMetadata,
        }),
        unchanged,
    })
}

/// The `file.path`s of the album `album_id`'s tracks, in order, and the cover it holds.
fn album_files(
    conn: &duckdb::Connection,
    album_id: &str,
) -> Result<(Vec<String>, Option<String>), String> {
    let current: Option<String> = conn
        .query_row(
            "SELECT cover FROM main.album WHERE id = TRY_CAST(? AS UUID)",
            [album_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("no album {album_id}"))?;
    let mut stmt = conn
        .prepare(
            "SELECT f.path FROM main.track t JOIN main.file f ON f.id = t.file \
             WHERE t.album = TRY_CAST(? AS UUID) ORDER BY f.path",
        )
        .map_err(|e| e.to_string())?;
    let paths = stmt
        .query_map([album_id], |row| row.get(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    Ok((paths, current))
}

/// The folder of an album whose tracks' `file.path`s are `paths`: the one most of them are in,
/// through any disc folders, as the scanner has it. `None` when that's the collection's root.
fn album_folder(paths: &[String]) -> Option<PathBuf> {
    let mut counts: Vec<(PathBuf, usize)> = Vec::new();
    for folder in paths
        .iter()
        .filter_map(|path| crate::scanner::album_directory(Path::new(path)))
    {
        match counts.iter_mut().find(|(f, _)| *f == folder) {
            Some((_, count)) => *count += 1,
            None => counts.push((folder, 1)),
        }
    }
    let (folder, _) = counts.into_iter().rev().max_by_key(|(_, count)| *count)?;
    crate::scanner::is_album_folder(&folder).then_some(folder)
}

/// Where a path as `file.path` stores it is on disk, the collection's canonical root being `root`.
fn on_disk(stored: &str, root: &Path) -> PathBuf {
    root.join(stored.strip_prefix("./").unwrap_or(stored))
}

#[cfg(test)]
mod tests;
