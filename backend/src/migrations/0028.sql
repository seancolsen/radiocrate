-- A contextual query's name can be "the app's", as its query already can.
--
-- The app's contextual queries (artist "albums" and "tags", album "tags") have
-- moved into code (`frontend/src/query/builtIns/contextualQueries.ts`,
-- specs/2026-12-built-in-defaults §4.3). A row of `metadata.contextual_query`
-- with one of their ids is now the user's override of it, each null column
-- meaning "the app's":
--
--   name  -> null, the app's; else the user's name for the query. No longer
--            `not null`.
--   query -> null, the app's; else the user's Querydown. Already nullable.
--
-- A row with any other id is still the user's own query, as before: its name
-- is always written, and a null query is one not yet written.

alter table metadata.contextual_query alter column name drop not null;
