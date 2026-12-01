-- A field's visibility can be "the app's", as the rest of its row already can.
--
-- The app's arrangement of its own tables' fields has moved into code
-- (`frontend/src/query/builtIns/fields.ts`, specs/2026-12-built-in-defaults
-- §4.2), so a row of `metadata.field` is now only the user's override, each
-- null column meaning "the app's". The built-ins hide fields (`track.id`,
-- `file.hash`, …), so a row made only to move a field, or to set what its
-- embedded records show, mustn't say it's visible:
--
--   visible -> null, the app's: visible unless a built-in hides the field;
--              true or false, the user's say. No longer `not null`, and no
--              longer `default true`.
--
-- Rows already here keep what they say: where the user's rows set something,
-- they win (§5). A row with every column null overrides nothing, and the app
-- deletes it as it writes one.
--
-- DuckDB won't alter a table an index depends on ("Cannot alter entry"), so
-- `field_key` (migrations 0014, 0019) is dropped around the change and made
-- anew.

drop index metadata.field_key;

alter table metadata.field alter column visible drop not null;

alter table metadata.field alter column visible drop default;

create unique index field_key on metadata.field (
  schema_name,
  table_name,
  (union_tag(field)::text),
  (field::text)
);
