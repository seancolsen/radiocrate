# Tracks that are part of a file, and the timeline manager

A track needn't be a whole audio file. `track.start_position` and
`track.end_position` (INTERVALs, each NULL at that end of the file) mark out the
stretch of its file that a track is, and several tracks can share one file.
That covers two things: a track with an intro or outro cropped off, and a file
holding several songs, each a track of its own. Almost every track has neither
marker.

- **The rule** is that no two tracks of a file cover the same audio. Nothing in
  the database enforces it. `frontend/src/audio/timeline.ts` is the model that
  keeps to it: a marker stops at the neighboring track, and a new track is cut
  out of one that's there or fills a stretch that none covers. Positions are
  seconds into the file, to the millisecond.
- **Playback** honors the markers in the audio engine (`audio/engine.ts`, "A
  track that is part of a file"). The store tells it each track's stretch
  (`regionOf`): a short list of every track with a marker, read at boot and
  again whenever a track is played (`loadTrackRegions`, `api/timeline.ts`),
  and corrected by the playing track's own metadata read. The engine starts the
  stream at the track's start, counts `position` and `duration` from there, and
  treats the end marker as the track's end: the next track, and a play logged.
  When the next track is the next stretch of the same file, nothing is loaded
  and the stream plays on, so songs that run into each other still do.
- **A track's `duration`** (the built-in computed column, and the album's total
  over it) is the length of its stretch, not of its file.
- **The timeline manager** (`components/TimelineManager.tsx`, state in
  `s.timeline`, actions in `stores/app/timeline.ts`) is the dialog that sets
  the markers, raised by "Manage timeline" on the now-playing bar's menu. It
  opens on the playing track's file and takes the bar's place. Playback isn't
  interrupted either way: opening it only switches the engine to the whole file
  (`inspect`), where positions are the file's, the file's end is a stop rather
  than the next track, and nothing is logged as played. The selected track's
  end marker is a stop too, for playback that gets there from before it
  (`setStopMarker`), so the track's end is heard as it will play; from past
  the marker, playback plays on. Closing it puts the playhead back inside the
  track if it was left outside.
- **The waveform** comes from `GET /api/tracks/{id}/waveform`
  (`backend/src/waveform.rs`): a lowest and highest sample for every 5 ms of
  the file, sent as the server decodes it, so a long file draws from the left
  while the rest is worked out. `audio/waveform.ts` holds it, with coarser
  copies for drawing zoomed out, and `audio/timelineView.ts` draws it on a
  canvas and takes the gestures.
- **The playhead stays in the middle** and the audio scrolls under it. Dragging
  the waveform, pressing it, or pressing the strip of the whole file under it
  all move the playhead, and so do "Go to start" and "Go to end". So "Set
  start here" and "Split track here" (or "Add track here", where no track is:
  the new track starts at the playhead either way) act at the one place the
  eye is already on, and no marker has to be dragged (though the selected
  track's can be, by the grips at their feet). That is also what makes it
  work on a phone.
- **Saving** is one `dml` request (`timelineOperations`): an update for each
  track that changed, and for each new track an insert of the track and of the
  credits it copies. A new track takes its album, disc number and credits from
  the track it was cut out of. It gets no rating, tags or plays. Its track
  number is the next tenth (`12` gives `12.1`), which is why `track_number` is
  a DOUBLE since migration 0024. Nothing is written before Save, and closing
  with unsaved changes asks first.
- **Deleting a track** that shares its file leaves the file alone: the delete
  planner only offers to delete a file no track refers to any more.

Tests: the model, the waveform data and the engine in `src/audio/*.test.ts`, the
store in `stores/app/timeline.test.ts`, the dialog's look in the `timeline/*`
stories, and the real thing in `tests/e2e/timeline.spec.ts`.
