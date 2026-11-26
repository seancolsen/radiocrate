-- Albums the user has decided against, so they know not to download one again.
--
-- An album is ignored as it's deleted, from the "Delete records" dialog. The
-- `album` record goes like any other, and an `ignored_album` record takes down
-- what's worth remembering of it, standing on its own:
--
--   title, year -> the album's, as they were when it was ignored
--   timestamp   -> when it was ignored (UTC, like every timestamp here)
--   reason      -> why, in the user's words, if they gave one
--
-- `artist_ignored_album` ties it to the album's main artists as they were: the
-- artists with the most credits on its tracks (all of them, on a tie), as the
-- album's `main_artists` computed column has it. Featured artists are left
-- out. Nothing ties an ignored album to an `album` record, so an album and an
-- artist are still related only through credits.

create table ignored_album (
  id uuid primary key,
  title text not null,
  year usmallint,
  timestamp timestamp_s not null,
  reason text
);

create table artist_ignored_album (
  artist uuid not null,
  ignored_album uuid not null,
  primary key (artist, ignored_album)
);

insert into metadata.relationship values
  ('main', 'artist_ignored_album', 'artist', 'main', 'artist'),
  ('main', 'artist_ignored_album', 'ignored_album', 'main', 'ignored_album');
