-- The app's default customizations, so that a new library starts out set up
-- for its music rather than bare: the record editor's fields arranged, the
-- tables ordered with a record picker each, a few contextual queries, presets
-- for every table, applied by default where it has one, and saved queries of
-- its tracks, albums and artists in the explorer.
--
-- The presets have since moved into code, as read-only built-ins
-- (`frontend/src/query/builtIns/presets.ts`, specs/2026-12-built-in-defaults),
-- and the saved queries below name them by their `builtin:` ids.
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
-- Fields name the app's computed columns, and contextual queries are keyed by
-- the ids below, which `metadata.field` refers to. Presets are written against
-- the app's computed columns and table settings too.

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

insert into metadata.field (schema_name, table_name, field, visible, "order", display, sorting)
select 'main', table_name, union_value(column_name := value), visible, "order", display, sorting
from (values
  ('album', 'id', false, 1, null, null),
  ('album', 'title', true, 2, null, null),
  ('album', 'year', true, 3, null, null),
  ('artist', 'id', false, 1, null, null),
  ('artist', 'name', true, 2, null, null),
  ('credit', 'track', true, null, '$title', null),
  ('file', 'id', false, null, null, null),
  ('file', 'hash', false, null, null, null),
  ('file', 'mtime', false, null, null, null),
  ('play', 'track', true, null, '$title', null),
  ('rating', 'id', false, null, null, null),
  ('role', 'id', false, null, null, null),
  ('tag', 'id', false, 1, null, null),
  ('tag', 'name', true, 2, null, null),
  ('track', 'id', false, 1, null, null),
  ('track', 'title', true, 2, null, null),
  ('track', 'start_position', false, 5, null, null),
  ('track', 'end_position', false, 6, null, null),
  ('track', 'album', true, 7, '$title', null),
  ('track', 'rating', true, 10, '$value $symbol $description', null),
  ('track', 'disc_number', true, 15, null, null),
  ('track', 'track_number', true, 16, null, null),
  ('track', 'file', true, 19, '$path @{truncate:start}', null),
  ('track_tag', 'track', true, null, '$title', null)
) as v (table_name, value, visible, "order", display, sorting);

insert into metadata.field (schema_name, table_name, field, visible, "order", display, sorting)
select 'main', table_name, union_value(multi_link := value), visible, "order", display, sorting
from (values
  ('album', {'related_table_name': 'track', 'fk_column_name': 'album'}, true, 4, '$track_number @{prefix:''#'' size:small color:light width:20 align:right}
$title', '\\disc_number
\\track_number
\\id'),
  ('artist', {'related_table_name': 'credit', 'fk_column_name': 'artist'}, true, 3, '$track.title
$role.name @{size:small align:right color:light width:[30 100]}', null),
  ('role', {'related_table_name': 'credit', 'fk_column_name': 'role'}, true, null, '$artist.name $track.title', null),
  ('tag', {'related_table_name': 'track_tag', 'fk_column_name': 'tag'}, true, 3, '$track.title
$track.main_artists @{size:small color:light}', '\\track.play_count \d
\\track.last_play \d
\\track.id'),
  ('track', {'related_table_name': 'credit', 'fk_column_name': 'track'}, true, 4, '$artist.name
$role.name @{color:light size:small width:60}', null),
  ('track', {'related_table_name': 'play', 'fk_column_name': 'track'}, true, 14, null, null),
  ('track', {'related_table_name': 'track_tag', 'fk_column_name': 'track'}, true, 18, null, '\\tag.#track \d')
) as v (table_name, value, visible, "order", display, sorting);

insert into metadata.field (schema_name, table_name, field, visible, "order", display, sorting)
select 'main', table_name, union_value(computed_column := value), visible, "order", display, sorting
from (values
  ('album', 'main_artists', true, 1.5, null, null),
  ('album', 'duration', true, 4.5, null, null),
  ('album', 'added', true, 6, null, null),
  ('album', 'first_play', true, 7, null, null),
  ('album', 'last_play', true, 8, null, null),
  ('album', 'play_count', true, 9, null, null),
  ('album', 'track_count', false, 10, null, null),
  ('album', 'avg_rating', true, 11, null, null),
  ('artist', 'added', true, 5, null, null),
  ('artist', 'first_play', true, 6, null, null),
  ('artist', 'last_play', true, 7, null, null),
  ('artist', 'play_count', true, 8, null, null),
  ('artist', 'album_count', false, 9, null, null),
  ('artist', 'track_count', false, 10, null, null),
  ('artist', 'avg_rating', true, 11, null, null),
  ('tag', 'track_count', true, 2.5, null, null),
  ('track', 'main_artists', true, 3, null, null),
  ('track', 'year', true, 8, null, null),
  ('track', 'duration', true, 9, null, null),
  ('track', 'added', true, 11, null, null),
  ('track', 'last_play', true, 12, null, null),
  ('track', 'play_count', false, 13, null, null),
  ('track', 'tags', true, 17, null, null),
  ('track', 'first_play', false, 21, null, null),
  ('track', 'artists', false, 22, null, null)
) as v (table_name, value, visible, "order", display, sorting);

insert into metadata.field (schema_name, table_name, field, visible, "order", display, sorting)
select 'main', table_name, union_value(contextual_query := value), visible, "order", display, sorting
from (values
  ('album', 'c605f7f5-3f69-4a95-94d8-f71fe1ddf374'::uuid, true, 5, null, null),
  ('artist', 'bd2943ee-b7ed-482b-aa1a-5e189764e839'::uuid, true, 4, null, null),
  ('artist', '276954a9-0032-4786-97cd-d0a9cb297d0b'::uuid, true, 12, null, null)
) as v (table_name, value, visible, "order", display, sorting);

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
