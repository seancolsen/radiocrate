-- Album covers: an attachment field, `album.cover`, holding the id of the
-- picture in `app.attachment` (specs/2026-11-attachment-fields). The scanner
-- fills it for a new album from a picture in its folder or in its tracks'
-- tags, and "Find cover art" fills it on request.
--
-- A library may already have a `cover` on `album`: the user could make one,
-- as an attachment field, from the Data structure page before this. Theirs is
-- kept as it is, so both statements leave anything already there alone.

alter table album add column if not exists cover text;

insert into metadata.relationship values
  ('main', 'album', 'cover', 'app', 'attachment')
on conflict do nothing;
