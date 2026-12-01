-- The app's default customizations for migration 0022's ignored albums, as
-- migration 0020 made them for the tables before: where the two tables sit in
-- the list of tables, the record editor's fields, and a default sort and
-- display preset for each. (The presets have since moved into code, as
-- built-ins: `frontend/src/query/builtIns/presets.ts`.)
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
