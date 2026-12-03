# Album covers

`album.cover` is the app's own attachment field (migration 0029, locked), first
in the album's built-in field order and shown after `$id` by the built-in album
display preset, with no annotation: its values are thumbnails because they're
attachments. Covers are found in two places, by `backend/src/covers.rs`:

1. **The album's folder**, through any disc folders (`album_directory`), never
   the collection's root. Pictures named `cover`, `front` or `folder` first,
   then `albumart…` and the like, then anything else; never one whose name says
   `back`, `cd`, `booklet`, `inlay` and so on. The first at least 300 px on its
   shorter side (`GOOD_SIDE`) ends the search.
2. **The tracks' tags,** only when the folder had nothing that good, read one
   track at a time until one has a picture: a front cover, else one of no stated
   kind (an MP4 `covr`). The larger of it and the folder's small picture wins.

Tags are read with **lofty** (`read_properties(false)`, so no audio is
decoded), which covers ID3v2 APIC (MP3, and an ID3 chunk in WAV and AIFF), FLAC
PICTURE blocks (skipping an ID3v2 tag stuck on the front), the base64
`METADATA_BLOCK_PICTURE` comment of FLAC, Ogg Vorbis and Opus, the legacy
`COVERART`, and MP4 `covr`. An APE tag's `Cover Art (Front)` items aren't in
lofty's generic tags, so MP3, APE and WavPack files are read a second time for
them. lofty is pinned at 0.24: 0.25 wants a newer `flate2`, a build dependency of
`libduckdb-sys`, and moving it rebuilds DuckDB (see `backend/Cargo.toml`).

**Files are untrusted.** Nothing is decoded to find a cover: a picture's type
is sniffed from its first bytes (`attachments::sniff`; a `-->` URL "picture"
isn't one), and only types thumbnails can be made of are taken. Its size comes
from its header (`thumbnails::dimensions_of`), under the thumbnail decoder's
limits (16 384 px a side, 512 MiB), so a PNG declaring 50 000 × 50 000 is
refused before anything is allocated. lofty checks every length a file declares
against its allocation limit (16 MiB), a folder picture over 64 MiB is passed
over unread, and a panic in lofty is caught. CMYK and progressive JPEGs go
through `zune-jpeg` like any other (`thumbnails/tests/fixtures`).

**The scanner** looks for a cover for each album it makes, which is to say for
new files only (it never reads a known file's tags again), after classifying
and before the batch (`scanner/album_covers.rs`). Albums are searched in
parallel, each cover is stored by `AttachmentStore::put` (deduplicated by
hash), and its record goes into `app.attachment` in the same transaction as the
album. Files are hashed in chunks rather than read whole. Fixtures for every
odd case are in `backend/tests/fixtures/covers/`, made by `make_fixtures.py`
there (it needs `ffmpeg`).

**"Find cover art…"** is a record action on albums (`album.find_cover` in
`record/actions.ts`), for any number of them. It names the `cover` field
(`fields: ["cover"]`), so the field offers it too, on its record: a button in
the record editor's field and the first entry of its menu, and the now-playing
bar's cover menu when the album has none. Its dialog (`FindCoverModal`, state
`coverSearch`) first reads the albums' titles and covers. "Re-fetch covers",
unchecked every time it opens, leaves out the albums that already have one
(`coverSearchAlbums`): they aren't listed, and with none left, Search is grayed
out. Checked, those albums are listed with the cover they have. Then a
checkbox per channel, "Folder" and "Track metadata", and the search goes one
album at a time through the `album.find_cover` RPC, which reads the album's
tracks under the lock, searches outside it, and sets the album's cover when
one is found (replacing what it had). When any cover changed, and before the
dialog says it's done, the open pages run again, the now-playing bar
refetches, and every record editor showing an album reads it again unless it
holds unsaved changes (`coverWrites`, which `createStores` hands to each
form's `refreshTables`). A new channel (MusicBrainz, say) is a field of
`AlbumFindCoverParams`, a `CoverSource`, and a checkbox.

**The now-playing bar** shows the playing track's album cover at its far left
(`AlbumCover` in `NowPlaying.tsx`), fetched with the track's title, artists and
album (`fetchTrackMetadata`), or a placeholder of the same size, so the play
button stays put. A click enlarges a cover into the attachment lightbox. Its
context menu offers "View album cover", "Find cover art…" when there's none,
and "Hide album cover", which writes `now_playing_album_cover = hidden` to
`settings.settings`: hidden for every track, on every device, until "Show album
cover" in the bar's actions menu deletes the row again. No row means shown.
