-- Attachments: content the user uploaded into an attachment field (a column
-- that links here), stored on disk under <db-dir>/attachments by its BLAKE3
-- hash, which is also its id. The same content attached twice is one
-- attachment. Nothing records a name. See specs/2026-11-attachment-fields.
--
-- The migration declares no links into it: each attachment field the user
-- makes declares its own, in metadata.relationship.
create table app.attachment (
  id text primary key check (regexp_full_match(id, '[0-9a-f]{64}')),
  mime text not null,      -- worked out at upload (spec §7.1)
  size bigint not null,    -- bytes
  width integer,           -- an image's pixels; null for anything else, or
  height integer,          --   until phase 3 has looked
  added timestamp not null default now()   -- UTC, as every timestamp here
);
