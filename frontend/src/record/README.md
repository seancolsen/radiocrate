# Deleting records

A result row's menu has "Delete track…" (one entry per table the row carries a
key for, as with "Edit"), and so does the record editor's actions menu, for the
records it's on. Nothing in the database cascades, and the DML API
refuses a delete that would leave a link dangling, so the frontend works out the
whole deletion before it writes anything, and sends it as one `dml` request.

- **The plan** is `frontend/src/record/deletePlan.ts`: pure, and driven only by
  the introspected tables and `metadata.relationship` rows of every schema, so
  a table of the user's own is followed like the app's. From the records being
  deleted it follows each link both ways, loading what it finds:
  - _Records that refer to a deleted record._ They're deleted with it where the
    referring column is `NOT NULL`. Where it's nullable there's a choice,
    defaulting to keeping them with the column set to NULL.
  - _Records a deleted record referred to_, where no record refers to one
    through that link any more (a file with no track left). Deleting such an
    orphan is a choice, defaulting to leaving it.

  A choice is made once per link, not per record, and whatever it adds to the
  deletion is followed in turn. Planning again after a choice reuses what's
  loaded.

- **The dialog** (`RecordDeleteModal.tsx`, state in `s.recordDelete`) shows a
  checkbox per link reached, checked and disabled where there's no choice. The
  checkboxes are a tree: each plan line has a `parent`, the line whose deleted
  records first led to it (a track's credits sit under "Delete 9 tracks", the
  artists they orphan under the credits). A `file` record is a "file record"
  in its wording, since deleting the audio is a separate checkbox. A
  choice the user changes is kept in `localStorage` (`deleteChoices`, by link:
  `track.album>album`), so the dialog comes up the same way next time.
- **The request** is ordered so that each delete runs after everything that
  refers to its record has gone, with the updates that clear columns first. A
  deletion can be tens of thousands of operations (a rating, with every track
  that has it), which is why the backend makes a run of like operations in one
  statement (`leading_run` in `backend/src/dml.rs`).

- **Audio files.** When the deletion takes `file` records, the dialog has one
  more checkbox, "Delete the audio file from disk", nested under the line that
  deletes the file records (after the lines, when they're what was asked for),
  checked unless the user
  unchecked it the last time (`localStorage` `deleteKeepsAudioFiles`). Checked,
  the request carries `deleteAudioFiles: true`, and the server
  (`backend/src/audio_removal.rs`) removes the audio of every `file` record the
  request deleted, found by comparing the table before and after. It does that
  in step with the transaction: each file is renamed aside, in its own folder,
  before the commit, so a file that can't be removed (a read-only collection)
  fails the request and puts back everything. Only after the commit are they
  removed, and then each folder that leaves empty, and each above it left empty
  in turn, short of the collection's own. A file that's already missing is
  passed over, and a path that leads outside the collection fails the request.
- **Folders left behind.** A folder that would be left with no audio but other
  files (cover art, a cue sheet, a rip log) isn't empty, so it stays unless
  asked. With each plan that takes `file` records, the store asks
  `collection.leftover_folders` which folders those are: for each file, the
  outermost folder above it, short of the collection's, with no audio left
  anywhere in it (an audio file on disk counts, record or not). The dialog
  offers them under the audio's checkbox, "Delete the rest of the folder",
  naming each and what's in it; it's off unless the user turned it on the last
  time (`deleteLeftoverFolders`), and only goes with the audio. Checked, the
  request names them in `deleteFolders`, and the server moves each aside whole
  with the audio, after checking again that it would hold no audio. Unchecked, the audio stays, and the
  next scan finds it and adds it again.
- **Ignoring albums** (`frontend/src/record/ignoreAlbum.ts`, migration 0022).
  Whenever the plan deletes albums, asked for or as orphans of their tracks,
  the dialog offers "Ignore this album in the future", off every time it
  opens, with a field for the reason once checked. It sits under the line that
  deletes the albums, or after the lines when the albums are what was asked
  for. Checked, the albums are deleted as usual, and the request goes on to
  insert an `ignored_album` for each (its own `title` and `year`, copied from
  the album; nothing links it to `album`), and an `artist_ignored_album` for
  each of its main artists: those with the most credits on its tracks, every
  one on a tie, as the album's `main_artists` computed column has it
  (`#credit.artist.name%top(\\%count \d)`). Those are read before the
  deletion and passed to a second plan as `PlanOptions.spare`, so they're never
  deleted as orphans.
