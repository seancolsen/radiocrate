-- Which of the app's built-in presets are defaults, where the user has said.
--
-- The app's presets are defined in code (`frontend/src/query/builtIns/
-- presets.ts`), read-only, and keyed `builtin:<table>/<section>/<slug>`. Each
-- says there whether it's applied by default. A row here holds the user's
-- choice instead: made the default, or no longer it, once another preset took
-- its place. A built-in with no row keeps the code's. See
-- specs/2026-12-built-in-defaults/spec.md (§4.4).
--
-- The ids are text, not UUIDs, and name no row: a built-in lives only in code.
create table app.built_in_preset_default (
  id text primary key,
  is_default boolean not null
);
