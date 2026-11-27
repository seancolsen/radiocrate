-- The app's default customizations for migration 0022's ignored albums, as
-- migration 0020 made them for the tables before: where the two tables sit in
-- the list of tables, the record editor's fields, and a default sort and
-- display preset for each.
--
--   ignored_album, artist_ignored_album -> listed last, in that order, after
--                                          the tables already arranged
--   ignored_album.id                    -> hidden from the record editor
--   ignored_album                       -> sorted latest first; shown as its
--                                          title, year, artists, the day it was
--                                          ignored and why
--   artist_ignored_album                -> sorted and shown by artist, then
--                                          album
--
-- The ignored album's `artists` is one of the app's computed columns, defined
-- in code (`frontend/src/query/computedColumns.ts`) rather than here, like the
-- rest of them.
--
-- Like 0020, this migration only inserts. Unlike 0020, it's safe to run on a
-- database whose metadata the user has customized: a row it would clash with,
-- the user's own arrangement of a table or field, or a default preset of their
-- own, wins, and that insert is skipped. A database with no table arranged yet
-- gets no position for these two either, which leaves them in name order with
-- the rest.

insert into metadata."table" (schema_name, table_name, visible, "order")
select 'main', table_name, true, last + rank
from
  (select max("order") as last from metadata."table"),
  (values ('ignored_album', 1), ('artist_ignored_album', 2)) as v (table_name, rank)
on conflict do nothing;

insert into metadata.field (schema_name, table_name, field, visible, "order", display, sorting)
values ('main', 'ignored_album', union_value(column_name := 'id'), false, null, null, null)
on conflict do nothing;

insert into app.preset (id, name, base_table, section, definition, is_default, created_at, modified_at)
select id::uuid, name, base_table, section, definition, true, now()::timestamp_s, now()::timestamp_s
from (values
  ('015d8fce-8b09-4c0f-ba4b-44b0aeba661f', 'Latest', 'ignored_album', 'sort', '\\timestamp \d'),
  ('da5fcda8-5d07-4eb4-b4ed-aeb3d54fc71d', 'Basic', 'ignored_album', 'display', '$id @{hide:yes}
$title @{width:[150 200]}
$year @{width:35}
$artists @{width:[200 300]}
$timestamp|to_date @{prefix:''Ignored '' color:light size:small}
$reason @{color:light}'),
  ('1c7dcb44-2e33-4dca-8e4c-633c9aa67c53', 'Artist, album', 'artist_ignored_album', 'sort', '\\artist.name
\\ignored_album.title'),
  ('32045a7f-5112-4b55-b406-743e843f9a1a', 'Basic', 'artist_ignored_album', 'display', '$artist @{hide:yes}
$ignored_album @{hide:yes}
$artist.name
$ignored_album.title
$ignored_album.timestamp|to_date')
) as v (id, name, base_table, section, definition)
on conflict do nothing;
