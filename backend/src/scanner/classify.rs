use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use rayon::prelude::*;
use uuid::Uuid;

use super::metadata::{extension_to_format, get_duration, get_track_metadata};
use super::progress::ScanProgress;
use super::types::{
    ExistingFiles, FileClassification, ModifiedEntry, MovedEntry, NewFileData, ScanResults,
};

static AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "flac", "ogg", "m4a", "opus", "wma", "aac", "aiff", "aif", "alac", "ape", "wav", "wv",
];

pub(crate) fn is_audio_file(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| AUDIO_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
}

/// Every audio file under `dir`, by its extension, except under `skip`: the
/// database directory, when it's inside the collection. That holds the
/// attachments the user uploaded (an uploaded FLAC isn't part of the
/// collection) and the database's extensions, none of them the collection's.
/// Each file found advances `progress`.
pub fn get_audio_files(dir: &Path, skip: &Path, progress: &ScanProgress) -> Vec<PathBuf> {
    let mut files = Vec::new();
    collect_audio_files(dir, skip, progress, &mut files);
    files
}

fn collect_audio_files(dir: &Path, skip: &Path, progress: &ScanProgress, files: &mut Vec<PathBuf>) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path == skip {
                continue;
            }
            if path.is_dir() {
                collect_audio_files(&path, skip, progress, files);
            } else if path.is_file() && is_audio_file(&path) {
                progress.advance();
                files.push(path);
            }
        }
    }
}

/// Returns a normalized path string relative to `collection_root`, prefixed with `./`.
/// Falls back to the original path string if canonicalization fails.
fn normalize_path(path: &Path, canonical_root: &Path) -> String {
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    canonical.strip_prefix(canonical_root).map_or_else(
        |_| path.to_string_lossy().to_string(),
        |rel| format!("./{}", rel.display()),
    )
}

/// Where a path as `file.path` stores it (`./Album/x.flac`, relative to the collection root, or
/// absolute when [`normalize_path`] couldn't make it relative) is on disk. Never resolved against
/// the working directory, which needn't be the collection root.
pub(super) fn stored_path_on_disk(stored: &str, canonical_root: &Path) -> PathBuf {
    canonical_root.join(stored.strip_prefix("./").unwrap_or(stored))
}

/// The file's BLAKE3 hash, read through in chunks rather than whole: the files are hashed several
/// at a time, and a long recording is hundreds of megabytes.
fn hash_file(path: &Path) -> Option<[u8; 32]> {
    let mut hasher = blake3::Hasher::new();
    hasher.update_reader(fs::File::open(path).ok()?).ok()?;
    Some(*hasher.finalize().as_bytes())
}

fn classify_file(
    path: &Path,
    existing: &ExistingFiles,
    canonical_root: &Path,
) -> Option<FileClassification> {
    let path_str = normalize_path(path, canonical_root);
    let meta = fs::metadata(path).ok()?;
    let size = meta.len();
    let mtime = meta
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_micros() as i64;

    if let Some((_, _, existing_size, existing_mtime)) = existing.by_path.get(&path_str) {
        if size == *existing_size && mtime == *existing_mtime {
            return Some(FileClassification::Skipped { path: path_str });
        }

        // mtime or size changed -- hash to determine if content actually changed
        let hash = hash_file(path)?;
        let (id, existing_hash, _, _) = existing.by_path.get(&path_str).unwrap();

        if hash == *existing_hash {
            // Content identical; just mtime drifted. Record as modified so we
            // persist the new mtime (hash/size/duration will be unchanged).
            let duration = get_duration(path);
            return Some(FileClassification::Modified {
                id: *id,
                path: path_str,
                real_path: path.to_path_buf(),
                hash,
                size,
                duration,
                mtime,
            });
        }

        let duration = get_duration(path);
        return Some(FileClassification::Modified {
            id: *id,
            path: path_str,
            real_path: path.to_path_buf(),
            hash,
            size,
            duration,
            mtime,
        });
    }

    // Path not in DB -- hash to check for moves or treat as new
    let hash = hash_file(path)?;

    if let Some(entries) = existing.by_hash.get(&hash) {
        for (id, original_path) in entries {
            // A known file with this content is gone from where it was: this is it, moved. If
            // it's still there, this is a copy, and a track of its own.
            if !stored_path_on_disk(original_path, canonical_root).exists() {
                return Some(FileClassification::Moved {
                    id: *id,
                    path: path_str,
                    mtime,
                });
            }
        }
    }

    classify_as_new(path, path_str, hash, mtime)
}

fn classify_as_new(
    real_path: &Path,
    path_str: String,
    hash: [u8; 32],
    mtime: i64,
) -> Option<FileClassification> {
    let ext = real_path.extension()?.to_str()?;
    let format = extension_to_format(ext)?;

    let (metadata, duration) = get_track_metadata(real_path)?;
    let size = fs::metadata(real_path).map_or(0, |m| m.len());

    Some(FileClassification::New(NewFileData {
        path: path_str,
        hash,
        size,
        duration,
        mtime,
        format: format.to_string(),
        metadata,
    }))
}

fn aggregate(classifications: Vec<FileClassification>) -> ScanResults {
    let mut skipped = Vec::new();
    let mut moved = Vec::new();
    let mut modified = Vec::new();
    let mut new_files = Vec::new();

    for c in classifications {
        match c {
            FileClassification::Skipped { path } => skipped.push(path),
            FileClassification::Moved { id, path, mtime } => {
                moved.push(MovedEntry { id, path, mtime });
            }
            FileClassification::Modified {
                id,
                path,
                real_path,
                hash,
                size,
                duration,
                mtime,
            } => modified.push(ModifiedEntry {
                id,
                path,
                real_path,
                hash,
                size,
                duration,
                mtime,
            }),
            FileClassification::New(data) => new_files.push(data),
        }
    }

    ScanResults {
        skipped,
        moved,
        modified,
        new_files,
    }
}

/// If a file ID appears in both moved and modified, the hash-based match (moved)
/// wins. The path-matched entry is reclassified as new.
pub fn resolve_conflicts(results: &mut ScanResults) {
    let moved_ids: HashSet<Uuid> = results.moved.iter().map(|m| m.id).collect();

    let conflicting: Vec<ModifiedEntry> = results
        .modified
        .extract_if(.., |m| moved_ids.contains(&m.id))
        .collect();

    for entry in conflicting {
        if let Some(FileClassification::New(data)) =
            classify_as_new(&entry.real_path, entry.path, entry.hash, entry.mtime)
        {
            results.new_files.push(data);
        }
    }
}

/// Discover audio files and classify them in parallel against existing DB state. Nothing under
/// `db_dir`, the database directory, is taken for the collection's. Reports the finding and the
/// reading to `progress`.
pub fn classify_all(
    collection_path: &Path,
    db_dir: &Path,
    existing: &ExistingFiles,
    progress: &ScanProgress,
) -> ScanResults {
    let canonical_root =
        fs::canonicalize(collection_path).unwrap_or_else(|_| collection_path.to_path_buf());
    let canonical_db_dir = fs::canonicalize(db_dir).unwrap_or_else(|_| db_dir.to_path_buf());
    // Walked from the canonical root, so that its paths compare with the database directory's.
    let audio_files = get_audio_files(&canonical_root, &canonical_db_dir, progress);
    progress.found(audio_files.len() as u64);

    progress.phase(
        api_schema::ScanPhase::Reading,
        Some(audio_files.len() as u64),
    );
    let classifications: Vec<FileClassification> = audio_files
        .par_iter()
        .filter_map(|path| {
            let classified = classify_file(path, existing, &canonical_root);
            progress.advance();
            classified
        })
        .collect();

    aggregate(classifications)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// A collection of its own for one test, removed when dropped.
    struct Collection(PathBuf);

    impl Collection {
        fn new(name: &str) -> Collection {
            let dir = std::env::temp_dir()
                .join(format!("radiocrate-classify-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Collection(fs::canonicalize(dir).unwrap())
        }

        fn path(&self, relative: &str) -> PathBuf {
            self.0.join(relative)
        }

        /// Writes a short, silent WAV at `relative`.
        fn write_wav(&self, relative: &str) {
            let path = self.path(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            let frames: u32 = 800;
            let data_len = frames * 2;
            let mut bytes = Vec::new();
            bytes.extend_from_slice(b"RIFF");
            bytes.extend_from_slice(&(36 + data_len).to_le_bytes());
            bytes.extend_from_slice(b"WAVEfmt ");
            bytes.extend_from_slice(&16_u32.to_le_bytes());
            bytes.extend_from_slice(&1_u16.to_le_bytes()); // PCM
            bytes.extend_from_slice(&1_u16.to_le_bytes()); // mono
            bytes.extend_from_slice(&8000_u32.to_le_bytes());
            bytes.extend_from_slice(&16000_u32.to_le_bytes());
            bytes.extend_from_slice(&2_u16.to_le_bytes());
            bytes.extend_from_slice(&16_u16.to_le_bytes());
            bytes.extend_from_slice(b"data");
            bytes.extend_from_slice(&data_len.to_le_bytes());
            bytes.resize(bytes.len() + data_len as usize, 0);
            fs::write(path, bytes).unwrap();
        }

        /// What the database would hold after scanning the file at `relative`: its record, as
        /// the scanner loads one.
        fn known(&self, relative: &str, id: Uuid) -> ExistingFiles {
            let path = self.path(relative);
            let meta = fs::metadata(&path).unwrap();
            let mtime = meta
                .modified()
                .unwrap()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_micros() as i64;
            let hash = hash_file(&path).unwrap();
            let stored = format!("./{relative}");
            ExistingFiles {
                by_path: HashMap::from([(stored.clone(), (id, hash, meta.len(), mtime))]),
                by_hash: HashMap::from([(hash, vec![(id, stored)])]),
            }
        }
    }

    impl Drop for Collection {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    // The working directory of a test is the crate's, not the collection's, as a server's
    // needn't be: a stored path tested against it would never exist.

    #[test]
    fn a_copy_of_a_known_file_is_new_while_the_original_stays() {
        let collection = Collection::new("copy");
        collection.write_wav("Album/01.wav");
        let id = Uuid::new_v4();
        let existing = collection.known("Album/01.wav", id);
        fs::create_dir_all(collection.path("Favorites")).unwrap();
        fs::copy(
            collection.path("Album/01.wav"),
            collection.path("Favorites/01.wav"),
        )
        .unwrap();

        let results = classify_all(
            &collection.0,
            &collection.path(".radiocrate"),
            &existing,
            &ScanProgress::default(),
        );

        assert!(results.moved.is_empty(), "the copy was taken for a move");
        assert_eq!(results.skipped, vec!["./Album/01.wav".to_string()]);
        let new: Vec<&str> = results.new_files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(new, vec!["./Favorites/01.wav"]);
    }

    #[test]
    fn audio_under_the_database_directory_isnt_scanned() {
        let collection = Collection::new("db-dir");
        collection.write_wav("Album/01.wav");
        // An uploaded attachment would have no extension, but nothing kept with the database
        // belongs to the collection, whatever it's named.
        collection.write_wav(".radiocrate/attachments/9c/upload.wav");
        collection.write_wav(".radiocrate/extensions/stray.flac");

        let results = classify_all(
            &collection.0,
            &collection.path(".radiocrate"),
            &ExistingFiles::default(),
            &ScanProgress::default(),
        );

        let new: Vec<&str> = results.new_files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(new, vec!["./Album/01.wav"]);
    }

    #[test]
    fn a_known_file_gone_from_its_path_is_moved() {
        let collection = Collection::new("move");
        collection.write_wav("Album/01.wav");
        let id = Uuid::new_v4();
        let existing = collection.known("Album/01.wav", id);
        fs::create_dir_all(collection.path("Favorites")).unwrap();
        fs::rename(
            collection.path("Album/01.wav"),
            collection.path("Favorites/01.wav"),
        )
        .unwrap();

        let results = classify_all(
            &collection.0,
            &collection.path(".radiocrate"),
            &existing,
            &ScanProgress::default(),
        );

        assert!(results.new_files.is_empty());
        let moved: Vec<(Uuid, &str)> = results
            .moved
            .iter()
            .map(|m| (m.id, m.path.as_str()))
            .collect();
        assert_eq!(moved, vec![(id, "./Favorites/01.wav")]);
    }
}
