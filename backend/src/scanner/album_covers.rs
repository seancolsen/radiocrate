//! Covers for the albums a scan makes: each new album's is looked for in its folder, then in its
//! tracks' tags ([`crate::covers`]), and stored as an attachment, before the scan's batch inserts
//! the album holding it.
//!
//! Only new albums are looked at: a scan makes an album only for new files, and a known file's
//! tags are never read again (see the module docs of `scanner`). The albums are searched in
//! parallel. Within one, the search stops as soon as it has a good cover, so a folder with one
//! reads no tracks, and the tracks are read only until one has a picture.

use std::path::{Path, PathBuf};
use std::time::Instant;

use rayon::prelude::*;
use tracing::{info, warn};

use super::classify::stored_path_on_disk;
use super::progress::ScanProgress;
use super::types::{StagingAttachment, StagingData};
use crate::attachments::AttachmentStore;
use crate::covers::{self, Channels, Source};

/// Finds and stores a cover for each of `data`'s albums, setting their `cover` and adding the
/// attachments' records to `data`. `root` is the collection's canonical root. Each album looked
/// at advances `progress`.
pub fn find_covers(
    root: &Path,
    store: &AttachmentStore,
    data: &mut StagingData,
    progress: &ScanProgress,
) {
    if data.albums.is_empty() {
        return;
    }
    let started = Instant::now();
    let found: Vec<(usize, StagingAttachment, Source)> = data
        .albums
        .par_iter()
        .enumerate()
        .filter_map(|(i, album)| {
            let _advance = Advance(progress);
            let folder = is_album_folder(&album.folder)
                .then(|| stored_path_on_disk(&album.folder.to_string_lossy(), root));
            let tracks: Vec<PathBuf> = album
                .tracks
                .iter()
                .map(|track| stored_path_on_disk(track, root))
                .collect();
            let cover = covers::find(
                folder.as_deref(),
                tracks.iter().map(PathBuf::as_path),
                Channels::ALL,
            )?;
            let id = store
                .put(&cover.content)
                .inspect_err(|e| warn!(album = %album.title, "couldn't store a cover: {e}"))
                .ok()?;
            let attachment = StagingAttachment {
                id,
                mime: cover.mime,
                size: cover.content.len() as u64,
                width: cover.width,
                height: cover.height,
            };
            Some((i, attachment, cover.source))
        })
        .collect();

    let from_folder = found
        .iter()
        .filter(|(_, _, source)| *source == Source::Folder)
        .count();
    info!(
        albums = data.albums.len(),
        from_folder,
        from_tags = found.len() - from_folder,
        elapsed_ms = started.elapsed().as_millis(),
        "found album covers"
    );
    for (i, attachment, _) in found {
        data.albums[i].cover = Some(attachment.id.clone());
        data.attachments.push(attachment);
    }
}

/// Advances the progress when dropped, so an album counts however its search ends.
struct Advance<'a>(&'a ScanProgress);

impl Drop for Advance<'_> {
    fn drop(&mut self) {
        self.0.advance();
    }
}

/// Whether an album's folder, as [`super::types::StagingAlbum::folder`] has it, is its own rather
/// than the collection's root, whose pictures belong to no album in particular.
pub(crate) fn is_album_folder(folder: &Path) -> bool {
    !(folder.as_os_str().is_empty() || folder == Path::new(".") || folder == Path::new("./"))
}
