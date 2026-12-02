//! Scanning the collection: matching each audio file on disk to the library's records.
//!
//! Each file is matched by its path, then by its content's hash ([`classify`]): a known path is
//! the same file (*modified*, if its size or mtime changed); an unknown path whose content matches
//! a record whose file is gone is that file, *moved*; anything else is *new*. A record whose file
//! is missing is never deleted.
//!
//! Tags are read only for a new file. A modified or moved file keeps its track, album and
//! artists as the library has them, so a retagged file's new tags never reach the library. That's
//! intentional: after its first scan the library is the record, and the user's edits in the app
//! aren't overwritten from the file (see "The scanner reads tags once" in `AGENTS.md`).
//!
//! A new album gets a cover, if its folder or its tracks' tags have one ([`album_covers`]).

mod album_covers;
mod classify;
mod metadata;
mod prepare;
mod scan;
mod staging;
mod types;

pub(crate) use album_covers::is_album_folder;
pub(crate) use classify::is_audio_file;
pub(crate) use prepare::album_directory;
pub use scan::scan;
