-- The app's default customizations, so that a new library starts out set up
-- for its music rather than bare: the record editor's fields arranged, the
-- tables ordered with a record picker each, a few contextual queries, presets
-- for every table, applied by default where it has one, and saved queries of
-- its tracks, albums and artists in the explorer.
--
-- The presets have since moved into code, as read-only built-ins
-- (`frontend/src/query/builtIns/presets.ts`, specs/2026-12-built-in-defaults),
-- and the saved queries below name them by their `builtin:` ids. So has the
-- arrangement of the record editor's fields (`builtIns/fields.ts`), which the
-- user's rows of `metadata.field` now override.
--
-- This migration only inserts rows, all of them into tables that are empty in
-- a database that has never been customized, and touches nothing else. A
-- database whose metadata was customized before this release can be left at
-- its own by skipping this migration (setting `meta.version` to 20 by hand).
--
-- Whatever the app can define in code is defined there instead, so that a
-- later release can change it without a migration: the computed columns
-- (`frontend/src/query/computedColumns.ts`), the custom comparisons
-- (`customComparisons.ts`), and each table's text search and linked record
-- comparison (`tableSettings.ts`). What's here is what has no such default.
--
-- Contextual queries are keyed by the ids below, which the built-in fields
-- (`builtIns/fields.ts`) refer to.

insert into metadata."table"
  (schema_name, table_name, visible, "order", record_picker_sorting, record_picker_display)
values
  ('main', 'track', true, -1, '\\play_count \d \\id', '$title
$main_artists @{color:light}'),
  ('main', 'artist', true, 0, '\\track_count \d \\id', '$name
$#track @{suffix:['' track'' '' tracks''] size:small color:light width:55 align:right}'),
  ('main', 'album', true, 0.5, '\\#play \d \\title \\id', '$title
$year @{width:30 color:light size:small}
$main_artists @{color:light width:[100 200]}'),
  ('main', 'credit', true, 5, null, null),
  ('main', 'role', true, 5.25, '\\#credit \d \\id', '$name
$#credit @{size:small color:light suffix:['' credit'' '' credits''] width:55 align:right}'),
  ('main', 'tag', true, 5.5, '\\#track_tag \d \\id', '$name
$#track_tag @{size:small color:light suffix:['' track'' '' tracks''] width:55 align:right}'),
  ('main', 'track_tag', true, 5.75, null, null),
  ('main', 'file', true, 6, null, null),
  ('main', 'play', true, 7, null, null),
  ('main', 'rating', true, 7.5, null, null);

insert into metadata.contextual_query (id, table_name, name, query)
values
  ('bd2943ee-b7ed-482b-aa1a-5e189764e839', 'artist', 'albums', '{"base":"album","filter":{"custom":"++#track{++#credit{artist.id:@id}}","presets":[]},"sort":{"custom":"\\\\year \\d"},"display":{"custom":"$title $year @{width:35 color:light}"}}'),
  ('276954a9-0032-4786-97cd-d0a9cb297d0b', 'artist', 'tags', '{"base":"tag","filter":{"custom":"++#track_tag{track{++#credit{artist.id:@id}}}","presets":[]},"sort":{"custom":"\\\\#track{++#credit{artist.id:@id}} \\d\n\\\\name \\\\id"},"display":{"custom":"$name\n$#track{++#credit{artist.id:@id}} @{size:small color:light width:20 align:right}"}}'),
  ('c605f7f5-3f69-4a95-94d8-f71fe1ddf374', 'album', 'tags', '{"base":"tag","filter":{"custom":"++#track_tag{track.album.id:@id}","presets":[]},"sort":{"custom":"\\\\#track{album.id:@id} \\d\n\\\\name \\\\id"},"display":{"custom":"$name\n$#track{album.id:@id} @{size:small color:light width:20 align:right}"}}');

-- A few saved queries in the explorer, so that a new library has something to
-- open: every track, album and artist, each with its table's default presets,
-- as a new query on that table gets them.
insert into app.query (id, definition)
values
  ('bafb2a66-f062-445b-906b-4349e13c107e', '{"base":"track","filter":{"custom":"","presets":[]},"sort":{"preset":"builtin:track/sort/artist-album-year"},"display":{"preset":"builtin:track/display/basic"}}'),
  ('598cf1e7-2966-4982-88ef-9030474b83a1', '{"base":"album","filter":{"custom":"","presets":[]},"sort":{"preset":"builtin:album/sort/artist-year"},"display":{"preset":"builtin:album/display/basic"}}'),
  ('8af59b39-e734-4cdc-86e6-6ec3ab01c994', '{"base":"artist","filter":{"custom":"","presets":[]},"sort":{"preset":"builtin:artist/sort/name"},"display":{"preset":"builtin:artist/display/basic"}}');

insert into app.source (id, name, created_at, modified_at, last_play, source_folder, position, query)
select id::uuid, name, now()::timestamp_s, now()::timestamp_s, now()::timestamp_s, null, position, query::uuid
from (values
  ('d71f68f3-21d9-48a5-b22e-85df3573c774', 'Tracks', 0, 'bafb2a66-f062-445b-906b-4349e13c107e'),
  ('f66e39b4-3ea1-44f1-8d47-8798dcdd9f1c', 'Albums', 1, '598cf1e7-2966-4982-88ef-9030474b83a1'),
  ('c49c83bb-5d81-4cf0-b040-e6a668b55a25', 'Artists', 2, '8af59b39-e734-4cdc-86e6-6ec3ab01c994')
) as v (id, name, position, query);
