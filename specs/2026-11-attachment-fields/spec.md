# Attachment fields

**Status:** decided; phases 0–4 implemented (§14) · **Drafted:** 2026-11-29 ·
**Revised:** 2026-11-29, with Sean's decisions, and again to add phase 0

An **attachment field** is a new kind of field: one attachment on one record,
in a field the user made. The user adds it to any table on the Data structure
page. From the record editor they upload into it, see a thumbnail if it's an
image, view it in a lightbox, and download it.

The other kinds of field each rest on one thing. A column field rests on a
DuckDB column, a computed column on a Querydown expression, and a contextual
query on a Querydown query. An attachment field rests on two:

- a **column in DuckDB**, which holds a reference;
- the **attachment's content on disk**, which the backend stores and serves,
  and makes thumbnails of.

This spec says how the two are joined, how the browser gets from a value in a
result to a thumbnail, and how the user asks for thumbnails in Querydown.

The first pass adds the capability only. RadioCrate itself gets no attachment
fields yet. Cover art on albums, pictures of artists and scanned CD booklets
are fields a user would make with it, and the design has to leave room for
them. Importing cover art embedded in audio files is planned, which is why
attachments are deduplicated by content.

It starts with a prerequisite of its own, **phase 0** (§3): the record editor
follows links across schemas, which today it doesn't. An attachment field is a
link from the user's table into `app`, so phase 0 lets it be an ordinary link
rather than a special case. Phase 0 is also useful by itself: a track's form
lists its entries in `app.playlist_track`.

The earlier draft compared the approaches. That comparison is kept, with the
reasons for each choice, in the decision log (§15). The rest of the spec states
only what was decided.

---

## 1. The short version

- An **attachment** is some content (bytes), stored once on disk under its
  **BLAKE3 hash**, plus one record in **`app.attachment`**, keyed by that hash.
  The record holds what the app knows about the content: media type, size, and
  an image's width and height. Nothing records a name.
- An **attachment field** is a nullable column on the user's table that
  **links to `app.attachment`**, declared in `metadata.relationship` like every
  other link. Its value is the hash. The link is what marks the column as an
  attachment field: no other marker exists.
- The same content attached in two places is **one attachment**: one record
  and one copy on disk.
- **Three routes** serve them. `POST /api/attachments` uploads. `GET
  /api/attachments/{id}/content` returns the original. `GET
  /api/attachments/{id}/thumbnail?size=N` returns an AVIF that fits an N × N
  box, where N is a rung of a fixed ladder. A thumbnail is made on first
  request and cached. The thumbnail route never touches the database.
- An upload starts **as soon as the user chooses it**. Saving the form is then
  an ordinary edit of the column's value.
- **Unreferenced attachments are collected.** When no attachment field holds
  an attachment's id any more, a collection pass removes the attachment after a
  grace period. Records don't own attachments, since several can share one.
- **In query results**, a column whose values come from an attachment field
  shows thumbnails by default. The annotation
  `@{formatter:{type:thumbnail size:48}}` adjusts them, and `@{formatter:none}`
  shows the raw id instead. A thumbnail sits in a slot at the left of the row,
  as tall as the row, and the other columns flow beside it.
- **First, phase 0:** the record editor works over every schema's tables and
  links, not only `main`'s.

```
 album (the user's table)       app.attachment                    <db-dir>/
 ────────────────────────       ──────────────                    ─────────
 id                             id    "9c41…e2" (BLAKE3, hex) ──▶  attachments/9c/9c41…e2
 title                          mime  "image/jpeg"                  (the content, no extension)
 cover ─── link ──────────────▶ size, width, height, added         thumbnails/v1/9c/9c41…e2/128.avif
 (an attachment field)                                              (made on first request)
```

---

## 2. Terminology

**This feature calls the thing the user attaches an _attachment_, and it uses
no other word for it.** The user-facing copy and the code use the same word.

- An **attachment** is one piece of stored content together with its record in
  `app.attachment`.
- An **attachment field** is a column that links to `app.attachment`, and the
  field the record editor shows for it.
- An attachment's **content** is its bytes. Its **id** is its hash.
- A **thumbnail** is a reduced AVIF picture of an image attachment.

**Why:** "file" already means something in RadioCrate. The `file` table holds
audio files, and the scanner, the delete planner and `audio_removal.rs` all
mean audio when they say "file". A second meaning would make both harder to
talk about, in the UI and in the code.

**Rules:**

- **UI copy says "attachment".** Examples: "Upload attachment", "Download
  attachment", "Remove attachment", "Attachment missing", and "Attachment" as a
  column type. Where the sentence makes it clear, a verb alone is fine
  ("Upload…", "Replace…"). Copy never says "file" for an attachment. The
  browser's own file picker is outside our control.
- **Code names say "attachment".** Examples: `attachments.rs`,
  `AttachmentField`, the `"attachment"` field kind, `api/attachment.ts`,
  `/api/attachments/…`, `<db-dir>/attachments/`, `AttachmentRow`. Never
  `FileField`, `fileStore` or `uploads/`.
- "File" stays correct for two things:
  - the `file` table and audio files;
  - filesystem operations inside the backend (`std::fs`, "a temporary file").

  A comment that means the attachment says "attachment" or "content".
- "Upload" is the act of sending content to the server. It isn't a noun for
  what's stored. The flag `--max-upload-size` limits an upload, so it keeps
  the word.

---

## 3. Phase 0: the record editor follows links across schemas

The record editor works over `main`'s tables only (`s.schema.tables`), and a
link to or from a table in another schema is dropped (`schemaLinks` keeps
only links whose target is among the tables it's given). Phase 0 has it work
over every schema's tables (`s.schema.allTables`), so it follows every
declared link, wherever its ends are.

**Why it's in this spec** (decision D26). An attachment field is a link from
the user's table into `app.attachment`. Without phase 0, the form would have
to recognize that one link by name, outside its link handling. With phase 0,
an attachment field is a link whose target happens to be `/app/attachment`.
Phase 0 has no attachment code and is useful alone, so it lands first, with
its own tests. If it grows, it can move to a spec of its own unchanged.

### 3.1 What the user gets

A record's form shows its links in every schema.

**Today's links** (migration 0019) that cross or sit outside `main`:

| Link | What the form gains |
| --- | --- |
| `app.playlist_track.track` → `track` | a track's form lists its **playlist tracks**: each is an entry of the track in a playlist, with that playlist and the entry's `position` |
| `app.playlist_track.playlist` → `app.playlist` | an entry shows its playlist as an embedded record |
| `app.source.playlist`, `.query`, `.source_folder` → `app.*` | these show when a source's record is open |
| `app.source_folder.parent` → `app.source_folder` | these show when a source's record is open |

A user's own schemas follow the same way. For example, a
`/lastfm/scrobble.track` link would list a track's scrobbles.

**In the form:**

- **Expanding** an embedded record from another schema shows its fields, as
  for any record.
- **Editing and saving** it works too: the DML API already takes a `schema`.
- **Deleting** it from the form works through the delete planner, which
  already follows relationships in every schema.

**On the Data structure page,** a table's field list shows these fields too.
Today `FieldNodes` passes `allTables` only for tables outside `main`; it uses
`allTables` for all of them.

### 3.2 What stays as it is

- **Which records a row of results offers to edit.** `recordKeyColumns` stays
  on `main`'s tables (decision D27). A playlist page's rows still offer "Edit
  track", never "Edit playlist track". A record of another schema is reached
  from within a form: open a track, expand its playlist tracks.
- **Contextual queries** stay on `main`'s tables (decision D28).
  `contextual_query.table_name` has no schema. A form on a table outside
  `main` shows none, and the Data structure page offers none for it. The
  contextual-query sites keep `s.schema.tables`: `contextKeyColumn`,
  `FieldQueryEditor`, `ProvisionalQueryRow`, `seedDefinition`.
- **No guard on editing app tables' records,** as decision D25 says for
  `app.attachment`. A user can now edit, say, `app.source.created_at` from a
  form. DML permissions, when they come, cover it.

### 3.3 Changes

1. **The form's tables.** Go through each use of `s.schema.tables` (31
   today). Those for the record form, field metadata, computed columns and the
   Data structure field list take `allTables` instead. Sites:
   - `stores/recordForm/model.ts`: `buildFormFields`, `computedFields`,
     `embedSpec`, `embeddedRecordQuery`, `recordDataQuery`, `keyConditions`,
     and the column lists;
   - `RecordEditorPanel.tsx`;
   - `FieldNodes.tsx`;
   - `takenComputedNames`;
   - the record descriptors in `stores/app/actions.ts`.

   Contextual queries keep the main-only list (§3.2). Table names in
   `allTables` are already the app's names: bare in `main`, `/app/playlist_track`
   elsewhere. Code that compares names keeps working.
2. **Compiling a record query.** `runViaApi` in `query/recordData.ts` passes
   `query.base` to `compile_sections` as it is, and a qualified name doesn't
   compile there. Pass `querydownTableName(query.base)`, as `compileSections`
   in `query/compile.ts` does. Look for any other direct `compile_sections`
   call with a table name and fix it the same way.

   Querydown text the form writes can name a table as `#/app/playlist_track`.
   That's valid, and it was probed in Querydown 8a8c792 along with
   `$#/app/playlist_track` on a track and `$playlist.name` on an entry.
3. **Saving.** `record/formSave.ts` writes `table: node.table` into insert,
   update and delete operations. Use `...dmlTable(node.table)`, which adds the
   `schema` off `main`. The same goes for any other DML the form builds: for
   example, `model.ts`'s `{ table: field.table, … }` edits, when they reach
   DML.
4. **Field metadata of a multi-record field.** `metadata.field`'s `multi_link`
   names a related table with no schema (`related_table_name`, `fk_column_name`).
   - It names it by **the app's name:** bare in `main`, `/schema/table`
     elsewhere, as `preset.base_table` already does (decision D29). The
     frontend writes `field.table` there already (`fieldMetadata.ts`,
     `recordForm.ts`), so nothing changes in the frontend.
   - **No migration is needed:** no row can name another schema yet.
   - **`ddl.rs`** carries `multi_link` rows on a table rename, a table drop
     and a column rename only `if table.schema == CURRENT_SCHEMA` (four
     places, around lines 637, 681, 855 and 885). Make each match the table's
     app name instead, so renaming or dropping a user's table in another
     schema, or one of its link columns, carries its rows too.
   - Update the doc comments on `MultiLink` (`api-schema`) and on `ddl.rs`'s
     `CURRENT_SCHEMA`.
5. **Live data after a save.** The app's own writes aren't echoed back to it
   as live updates. A form that saves a record of a live table leaves that
   table's live data stale until the user refreshes. For example, saving
   `app.source` (a playlist's name) leaves the explorer stale, and saving
   `rating` leaves the rating menus stale.
   - After a form save, reload the live data of each table it wrote that has a
     topic, as `afterRecordDelete` does after a deletion (decision D30). The
     topics are those of `TABLE_TOPICS` in `dml.rs`.
   - This already happens for `rating`. Phase 0 makes it more likely.
6. **A name for playlists.** An `/app/playlist` record holds only `id` and
   `definition`. Its name is in `app.source`, so an entry's embedded playlist
   would otherwise show an id.
   - Add a built-in computed column to `BUILT_IN_COMPUTED_COLUMNS`:
     `/app/playlist.name = #/app/source.name%min`. It compiles, as probed.
   - Give `/app/playlist` and `/app/query` built-in record displays naming
     them by it, in `BUILT_IN_TABLE_QUERYDOWN`.
   - Check that both built-in maps take a qualified table name as their key.
     Generated definitions already cover `allTables`.
7. **The record picker** for a scalar link into another schema (an entry's
   `playlist`, say) compiles through `compileSections`, so its base works. Its
   settings are keyed by schema already (`metadata."table"`). Check it in a
   story.

### 3.4 Tests and acceptance

- **Vitest:**
  - `buildFormFields` over `allTables` gives `track` a multi-record field for
    `/app/playlist_track`, and gives `/app/playlist_track` scalar links to
    `/app/playlist` and `track`;
  - `formSave` operations carry `schema: "app"`;
  - a record query with a qualified base compiles;
  - a save that writes `app.source` asks for sources to be reloaded.
- **Backend:** renaming and dropping a table in a user's schema, and renaming
  its link column, carry the `multi_link` rows that name it as `/s/t`.
- **Harness:** a story of a track's form with its playlist tracks expanded.
  The fixture (`recordFixture.ts`) gains the `app` tables and their links.
- **E2E** (`record.spec.ts`, or a new `playlistEntries.spec.ts`):
  1. Arrange through the API: put a track in a playlist.
  2. Open the track's form. It lists the entry, with the playlist by name.
  3. Change the entry's position and save. After a reload, the playlist's page
     shows the new order.

**Done when** a track's form lists its playlist entries, with their playlists
by name, and an edit to one saves.

---

## 4. What the user gets

### 4.1 Making an attachment field

The Data structure page's new-column dialog offers **Attachment** among its
types (Text, Whole number, …, Id). Choosing Attachment hides "Links to",
"Required" and "Default". The result is a nullable column of the given name
that links to `app.attachment`:

```json
{ "op": "addColumn", "schemaName": "main", "tableName": "album",
  "columnName": "cover", "dataType": null, "notNull": false, "default": null,
  "link": { "schemaName": "app", "tableName": "attachment" } }
```

The column takes the key's type, `VARCHAR`. `ddl.rs` needs no new operation
for this: `addColumn` with a `link` already exists.

- **Any table, locked ones included.** A locked table takes new columns, so
  `cover` can go on `album`. The column belongs to the user, who can rename it
  and drop it.
- **The existing column dialog** shows Attachment as the type of a column that
  links to `app.attachment`. Changing it to another type removes the link
  (`setColumnLink` with `null`) and leaves the hashes behind as text.
- **On the page,** an attachment field gets its own icon (`Icons.Attachment`,
  a paperclip) in `FieldNodes.tsx`.
- **`/app/attachment` is never offered under "Links to".** Attachment is
  chosen as a type. (`linkTargets` may already leave out tables outside
  `main`. If it doesn't, filter this one out.)

### 4.2 The attachment field in the record editor

Attachment fields are a sixth `FormField` kind, `attachment`. It's a
`DataField`: its value is the column's value (the hash, or null), loaded with
the record and saved by the same path as a primitive field.

| State | Shows |
| --- | --- |
| Empty | "No attachment", muted, and an **Upload…** button. The field also takes an item dropped from the desktop. |
| Uploading | a progress bar with a percentage, and a **Cancel upload** button |
| An image | a thumbnail in a 64 px box, its type ("JPEG image"), size ("2.4 MB") and dimensions ("1200 × 1200") |
| Any other attachment | an icon for its type (PDF, audio, video, text, generic), its type and size |
| No such attachment | "Attachment missing": the value names an id with no record, or the content is gone from disk |
| Bulk edit, values differ | "3 different attachments", as other varied values are shown |

**Actions:**

| Action | Offered for | What it does |
| --- | --- | --- |
| **View attachment** | images and PDFs | opens the lightbox or a tab (§4.3) |
| **Download attachment** | every attachment | §4.3 |
| **Replace…** | every attachment | uploads, then sets the value |
| **Remove attachment** | every attachment | sets the value to null |

Icon-only actions are `IconButton`s, whose label is the tooltip.

Replace and Remove are pending edits like any other. They get the modified
star, they happen on Save, and they can be undone.

**Upload when chosen** (decision D10):

- Choosing or dropping content starts the upload at once. When it finishes,
  the field's value becomes the new id, as an unsaved edit.
- Discarding the form leaves the attachment unreferenced, and collection
  removes it later (§9).
- **Bulk edit** uploads once and sets the same id on every record.
- **A failed upload** leaves the value as it was and shows the error under the
  field. For `413` the copy is "Too large to upload: the server takes up to
  100 MB", with the limit taken from the response. Any other failure shows the
  server's message.

**The details shown** for an attachment (type, size and dimensions) come from
its record:

- The form reads `app.attachment` with raw SQL for the ids its records hold
  (`api/attachment.ts`), as other app tables are read.
- An upload's response seeds the same cache, so a new attachment shows its
  details without a reload.

**The thumbnail** in the field asks the ladder for `64 × devicePixelRatio`,
rounded up (§8.1). An AVIF has none (§8.3), so the field shows its original,
scaled by CSS: browsers draw JPEG, PNG, GIF, WebP and AVIF themselves.

### 4.3 Viewing and downloading

**The lightbox** opens for an image. It's a portal, with:

- the image fitted to the viewport;
- the attachment's type, size and dimensions;
- **Download attachment**, and a close ×;
- Escape to close.

It first shows the thumbnail of the smallest rung that covers the viewport's
longer side in device pixels, up to 2048. It then swaps in the original when
two things hold:

- the original is a type the browser draws (JPEG, PNG, GIF, WebP, AVIF);
- the original is larger than that thumbnail.

**A PDF** opens in a new browser tab (`target="_blank"`), served inline, where
the browser's own viewer has room. Other types have no View action.

**Download** is a link to the content route with a `download` name (§7.2):

- The name is "<record> – <field>": the record's title, then the field's
  label. Example: `Kind of Blue – cover`. The form's header says only "Edit
  album", so the title is the record's descriptor, as a tab named for a record
  takes it (`recordDescriptor`: its `name`, else its `title`, else another
  short text field), and the table's noun when it has none.
- The server sanitizes the name and adds an extension from the media type, so
  the saved name is `Kind of Blue – cover.jpg`.
- Nothing about the attachment carries a name. Every download name is made up
  this way (decision D5).

### 4.4 Not in the first pass

- **Thumbnails in embedded records and the record picker.** Phase 4 covers the
  results grid only.
- **A list of attachments as a row of thumbnails** (`$#album.cover%list` on an
  artist).
- **More than one attachment in a field.** Several pictures of an artist is a
  child table with an attachment field (`artist_picture`: a link to `artist`,
  an attachment field, an `order`). The multi-record field already lists such
  a table.
- **Thumbnails of anything but raster images:** a PDF's first page, video.
- **Importing embedded cover art from audio tags.** It will write into the
  same store; the dedup design is for it.
- **Guards on editing `app.attachment`'s records.** That waits for the planned
  "DML permissions" (decision D25).
- **Any attachment field made by a migration.**

---

## 5. Data model

### 5.1 `app.attachment`

Migration `0025.sql`:

```sql
-- Attachments: content the user uploaded into an attachment field (a column
-- that links here), stored on disk under <db-dir>/attachments by its BLAKE3
-- hash, which is also its id. The same content attached twice is one
-- attachment. Nothing records a name. See specs/2026-11-attachment-fields.
create table app.attachment (
  id text primary key check (regexp_full_match(id, '[0-9a-f]{64}')),
  mime text not null,      -- worked out at upload (spec §7.1)
  size bigint not null,    -- bytes
  width integer,           -- an image's pixels; null for anything else, or
  height integer,          --   until phase 3 has looked
  added timestamp not null default now()   -- UTC, as every timestamp here
);
```

- **`id`** is the lowercase hex BLAKE3 hash of the content: 64 characters. The
  `CHECK` keeps anything else out, whoever writes it. It was probed on DuckDB
  2.0.0, along with `ON CONFLICT DO NOTHING` against it.
- **`mime`** is a bare `type/subtype`, lowercased, with parameters dropped.
- **`size`** is informational. Responses take their `Content-Length` from the
  disk, since `size` can be edited (decision D25).
- **`width` and `height`** are filled in phase 3 (§8.4).
- **`added`** is when this content first arrived. Uploading content that
  already exists changes nothing about the record.

**Also in migration 0025's change:**

- `LOCKED_TABLES` (`api-schema/src/locked.rs`) gains `app.attachment` and all
  six of its columns. Then run `cargo xtask gen-api`.
  `the_locked_list_is_what_the_migrations_create` holds it.
- `TABLE_TOPICS` (`dml.rs`) gains `("app", "attachment", None)`. Attachments
  are data, not setup, so they announce no live topic.
- `ENTITY_NAMES` (`query/entityNames.ts`) gains `/app/attachment`:
  attachment, attachments.
- `APP_TABLES` (`query/appTables.ts`) gains `attachment: "/app/attachment"`.
- The migration inserts no `metadata.relationship` rows. The user's attachment
  fields make their own.

### 5.2 An attachment field's column

A nullable `VARCHAR` on the user's table, with a `metadata.relationship` row
whose target is `app.attachment`. A column **is** an attachment field when it
has that link, and a column only gets one this way. A user can also turn an
existing text column of hashes into an attachment field, or turn an attachment
field back, with the dialog.

How each layer recognizes one:

| Layer | Recognizes an attachment field by |
| --- | --- |
| Introspection SQL | nothing new: the link is already in its `links` |
| Frontend schema | `column.link === APP_TABLES.attachment` (`SchemaColumn.link` carries the target's app name) |
| Record form | that test, in `buildFormFields`: of the links it finds (over `allTables`, from phase 0), one whose target is `/app/attachment` makes an attachment field rather than a scalar link |
| Backend | only collection (§9) and `dml`'s delete of attachment records care. Both read `metadata.relationship`. |

Querydown follows the link like any other. These were checked against the
vendored compiler (Querydown 8a8c792), with the lineage it produces:

| Querydown | SQL | Lineage |
| --- | --- | --- |
| `#album $cover` | `SELECT album.cover` | `album.cover` |
| `#album $cover.id $cover.mime` | a `LEFT JOIN app.attachment`, selecting `attachment.id` | `app.attachment.id` |
| `#track $album.cover` | through `album` | `album.cover` |
| `#/app/attachment $id $#album` | how many albums use each attachment | — |

The compiler doesn't shortcut `cover.id` to `album.cover`. That matters to
§11.2: `$cover.id` traces to `app.attachment.id`, which is not an attachment
field, so it shows as text.

---

## 6. The store on disk

```
<db-dir>/
  attachments/
    9c/9c41…e2            one attachment's content: named by its id, no extension
    .incoming/<uuid>      an upload in progress
    .trash/9c41…e2        collected (§9), kept 30 days
  thumbnails/
    v1/9c/9c41…e2/128.avif
    v1/9c/9c41…e2/failed  the content didn't decode (§8.3)
```

- **`<db-dir>`** is the database directory: `.radiocrate` in the collection,
  unless `--db-dir` names another. Attachments go wherever the database is, as
  `extensions` does, so a database kept elsewhere keeps its attachments with
  it.
- **Two levels**, by the id's first two hex characters.
- **No extension.** The scanner takes a file for audio by its extension alone.
  An uploaded FLAC stored as `….flac` would be scanned into the library.
- **The scanner skips `<db-dir>`** when it's inside the collection.
  `get_audio_files` (`scanner/classify.rs`) recurses into everything today,
  `.radiocrate` included. Skip it even though the store has no extensions:
  `extensions/` and anything else kept there doesn't belong in a scan either.
- **Backups:** `attachments/` and the database belong together.
  `thumbnails/` is disposable, and deleting it is always safe.

---

## 7. The HTTP API

A new module, `backend/src/attachments.rs`, with three routes on the
`/api` router in `server.rs`:

| Route | Does |
| --- | --- |
| `POST /api/attachments` | stores the body, answers its `AttachmentRow` |
| `GET` / `HEAD /api/attachments/{id}/content` | the original |
| `GET /api/attachments/{id}/thumbnail?size=N` | an AVIF fitting N × N (phase 3) |

`AttachmentRow` is a new `api-schema` type, exported to TypeScript by
`gen-api`:

```rust
/// One record of `app.attachment`, as an upload answers it.
pub struct AttachmentRow {
    pub id: String,        // the content's BLAKE3 hash, lowercase hex
    pub mime: String,
    #[ts(type = "number")]
    pub size: i64,
    pub width: Option<i32>,
    pub height: Option<i32>,
    pub added: String,     // UTC civil time, YYYY-MM-DD HH:MM:SS
}
```

**An `{id}`** that isn't 64 lowercase hex characters is answered `404`. It's
checked before any path is built from it.

### 7.1 Upload

`POST /api/attachments`. The body is the content itself, not
`multipart/form-data` (decision D11). `Content-Type` is the browser's guess,
which may be absent. No name is sent.

**What the handler does:**

1. **Check the size up front.** Refuse with `413` when `Content-Length`
   exceeds the limit. Refuse an empty body with `400`.
2. **Stream the body** to `attachments/.incoming/<uuid v4>`. Hash it with
   `blake3` and count bytes along the way. If the count passes the limit
   mid-stream, stop, delete the temporary file and answer `413`. Nothing is
   held in memory beyond a chunk.
3. **Flush and `fsync`.** If `attachments/<id[0..2]>/<id>` already exists,
   delete the temporary file. Otherwise rename it there, creating the folder.
   Two identical uploads racing both rename onto the same name with the same
   bytes, which is harmless.
4. **Work out `mime`** from the first bytes (below), and phase 3's width and
   height.
5. **Insert the record** under `AppState::write(origin, &[], …)`, naming its
   columns: `INSERT INTO app.attachment (id, mime, size, width, height) VALUES
   (…) ON CONFLICT DO NOTHING`. Then read the row back and answer it, `200`,
   as JSON.

   Content that was already there answers its existing record, whose `mime`
   and `added` are unchanged. A record whose content had gone missing from
   disk (collected, or deleted by hand) gets it back, since step 3 has just
   written it.

   If the insert fails, the content stays on disk with no record, and
   collection sweeps it (§9).

**The limit** is `--max-upload-size <MB>`, in megabytes of 10⁶ bytes,
**default 100**. It goes on `serve` in both binaries' `ServeArgs`
(`radiocrate/src/main.rs`, `backend/src/main.rs`) and into `AppState`.
The default stays under the 100 MB request limit of Cloudflare's plans below
Enterprise, which is how Sean deploys. The `413`'s body says the limit:
`{"maxUploadSize": 100000000}`. The route sets `DefaultBodyLimit::disable()`
and counts for itself, since it reads the body as a stream.

**Working out `mime`**, in order:

1. **The first bytes**, against these signatures. A match is authoritative.

   | Signature | Type |
   | --- | --- |
   | `FF D8 FF` | `image/jpeg` |
   | `89 50 4E 47 0D 0A 1A 0A` | `image/png` |
   | `GIF87a`, `GIF89a` | `image/gif` |
   | `RIFF` ….`WEBP` | `image/webp` |
   | `….ftyp` with brand `avif` or `avis` | `image/avif` |
   | `BM` | `image/bmp` |
   | `II*\0`, `MM\0*` | `image/tiff` |
   | `%PDF-` | `application/pdf` |

   The same function serves §8.3, so the two can't disagree.
2. **Otherwise the browser's `Content-Type`**, if it parses as
   `type/subtype`. It's lowercased and its parameters are dropped.
3. **Otherwise `application/octet-stream`.**

There's no guess from a name, since none is sent (decision D13).

### 7.2 Content

`GET /api/attachments/{id}/content[?download=<name>]`, and `HEAD` the same.

**Steps:**

1. Read the record's `mime` on a blocking thread (`spawn_blocking`, as
   `stream.rs` does).
2. No record: `404`. A record but nothing on disk: `404`, logged with the path
   as a missing track is.
3. Serve the content with tower-http's `ServeFile`, which handles `Range`
   (`206`, `416`), `HEAD`, `Last-Modified` and `If-Modified-Since`.
4. Then set the headers below over its own.

**Headers:**

| Header | Value |
| --- | --- |
| `Content-Type` | `mime` when it's on the inline list, else `application/octet-stream` |
| `X-Content-Type-Options` | `nosniff` |
| `Content-Disposition` | `inline` when the type is on the inline list and there's no `download`; otherwise `attachment; filename="…"; filename*=UTF-8''…` |
| `Content-Length` | the size on disk (`ServeFile`'s) |
| `Accept-Ranges` | `bytes` |
| `ETag` | `"<id>"`. `If-None-Match` naming it is answered `304` before `ServeFile` runs. |
| `Cache-Control` | `private, max-age=31536000, immutable` |
| `Content-Security-Policy` | `sandbox`, on every response, a PDF's included: Chrome shows a PDF under it (checked in phase 1, §16) |

**The inline list** is the types served under their own type and shown in
place: `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/avif`,
`image/bmp`, `image/tiff`, `application/pdf`, `text/plain`, `audio/*` and
`video/*`.

Anything else is sent as `application/octet-stream` with `attachment`,
whatever its record says. That covers SVG, HTML, XML and JavaScript. These
responses come from the app's own origin, so an attachment shown inline as
HTML or SVG would run script as the app. Sniffing settles the image types and
PDF, so a user who edits `mime` to `text/html` gets a download.

**Immutable caching is safe.** The bytes behind an id can't change. Two things
could still go stale:

- **`mime` edited by hand.** A browser that cached the old response keeps its
  old type. That's acceptable.
- **The download name.** It is part of the URL, so a different name is a
  different cache entry.

**The download name:**

- **The `download` parameter is sanitized:**
  - control characters, `/`, `\` and `:`*?"<>|` are removed;
  - runs of whitespace collapse to one space;
  - it's trimmed, and cut at 150 bytes on a character boundary.
- **The extension** for the media type is then added, unless the name already
  ends with it (`back.PNG` stays as it is): jpg, png, gif, webp, avif, bmp,
  tif, pdf, txt, mp3, flac, ogg, opus, m4a, wav, mp4, webm, zip. A type not in
  that table gets none.
- **Without `download`**, or when nothing is left after sanitizing, the name
  is `attachment-<first 12 characters of id>`.
- **`filename=`** carries an ASCII fallback (non-ASCII becomes `_`), and
  **`filename*=`** carries the real name.
- **The table is our own.** `mime_guess` is only in the lockfile through
  tower-http, and using it directly would mean editing `backend/Cargo.toml`.

### 7.3 Thumbnail

`GET /api/attachments/{id}/thumbnail?size=N`. See §8 for what's made. The
route itself:

- **No database.** The content's path follows from the id, and so does the
  cached thumbnail's. A page of results asks for dozens of thumbnails at once,
  maybe while a query holds the connection, and none of them waits on it.
- **Answers:**

  | Status | When |
  | --- | --- |
  | `200` `image/avif` | the thumbnail, cached or just made |
  | `400` | `size` isn't a rung of the ladder |
  | `404` | no such content on disk |
  | `415` | content no thumbnail can be made of. The body is JSON, `{"mime": "application/pdf"}`, giving the sniffed type, or `null` when none matched, so the client can pick an icon. |

  `415` rather than `404`, so the answer can change to `200` when more kinds
  get thumbnails, with no change to the client.
- **Headers on `200`:**
  - `Content-Type: image/avif`;
  - `Content-Length`;
  - `ETag: "<id>-<N>-v1"`, with `If-None-Match` answered `304`;
  - `Cache-Control: private, max-age=31536000, immutable`;
  - `X-Content-Type-Options: nosniff`.

---

## 8. Thumbnails

### 8.1 Sizes and fit

- **The ladder:** 32, 64, 128, 256, 512, 1024, 2048. Any other `size` is `400`,
  never rounded, so one thumbnail has one URL. The client rounds up
  (`thumbnailRung(px)` in `query/attachments.ts`) and lets the browser scale
  down.
- **Fit:** scaled, keeping its proportions, so neither side exceeds N. There's
  no crop and no padding: 1000 × 500 at 128 is 128 × 64. Cropping for
  `fit:cover` happens in the browser (§11.4).
- **Never enlarged.** An image already inside the box is re-encoded at its own
  size.

### 8.2 The cache

- **The path:** `thumbnails/v1/<id[0..2]>/<id>/<N>.avif`, written to
  `<N>.avif.<uuid>.tmp` beside it and renamed in.
- **`v1`** is the encoder settings' version, a constant in `attachments.rs`.
  When the settings change, bump it. Collection removes the folders of other
  versions (§9).
- **Concurrency:**
  - encoding runs on blocking threads behind a semaphore of
    `available_parallelism() − 1`, at least 1;
  - a second request for the same `(id, N)` while one is being made waits for
    that one's result rather than making another (a map of in-flight jobs to a
    shared cell);
  - a client that goes away doesn't cancel a job in progress, whose result is
    cached for next time.

### 8.3 Making one

1. **Sniff the content's first bytes (§7.1).** Only JPEG, PNG, GIF, WebP, BMP
   and TIFF are decodable, and anything else is `415`. AVIF can't be decoded
   without a native AV1 decoder (`image`'s `avif-native` feature needs dav1d).
   An AVIF upload therefore has no thumbnail, though the lightbox shows its
   original.
2. **Check for a `failed` marker.** If the id's folder has one, answer `415`
   without decoding again.
3. **Decode,** with `image::ImageReader` and `Limits`. Set the largest side to
   16 384 and allocation to 512 MiB, so a small upload that expands to a
   gigapixel picture is refused. An animation gives its first frame.
4. **Apply the EXIF orientation** (`ImageDecoder::orientation` and
   `DynamicImage::apply_orientation`). Then drop all metadata.
5. **Resize** when the larger side exceeds N: `DynamicImage::resize(N, N,
   FilterType::Lanczos3)`, which fits and keeps proportions.
6. **Encode:**
   - convert to RGBA8 if the image has alpha, else RGB8;
   - use `image::codecs::avif::AvifEncoder::new_with_speed_quality`, at
     speed 10 and quality 75 (settled in phase 3, §8.5; the values are
     recorded beside `v1`);
   - colour profiles are ignored: the pixels are taken as sRGB.
7. **On a decode error:**
   - write an empty `failed` file;
   - log the error with the id;
   - answer `415` with the sniffed type.

### 8.4 Width and height

From phase 3:

- **At upload,** for a decodable image, read the dimensions from the header
  (`ImageReader::into_dimensions`, after orientation: a rotated photo's width
  and height are swapped). They go into the insert.
- **At startup,** fill them for any image attachment that lacks them, which
  covers uploads from before phase 3. An image that won't decode stays null
  and is tried again next time. There won't be many.

### 8.5 Dependencies

Only phase 3 adds any. The line:

```toml
image = { version = "0.25", default-features = false, features = [
    "avif", "bmp", "gif", "jpeg", "png", "rayon", "tiff", "webp",
] }
```

- **Version:** `cargo info` on 2026-11-29 gives image 0.25.10, which needs
  Rust 1.88. The toolchain is 1.97.1.
- **Pure Rust:** `avif` pulls in `ravif` and `rav1e`. `rayon` is already a
  dependency.
- **No `nasm`.** image's `nasm` feature turns on rav1e's x86 assembly, which
  needs `nasm` installed. It's in neither the dev container nor the
  Dockerfile. Leave it off at first. Measure a 128 and a 1024 encode on the
  release build. Add the feature, and `nasm` to both images, only if a 1024
  encode takes over about a second.
- **Measured in phase 3** (2026-11-29), on a release build of the scratch
  crate in the dev container (x86-64, 4 cores, under some load from other
  work), from a 3000 × 3000 photo-like JPEG of 4 MB (a plasma fractal with
  shapes, text and noise, made with ImageMagick). Three runs each:

  | Size | Speed | Decode and fit | Encode | Total | Bytes |
  | --- | --- | --- | --- | --- | --- |
  | 128 | 8 | 330–380 ms | 70–90 ms | 400–465 ms | 2.4–2.9 kB |
  | 1024 | 8 | 385–470 ms | 1.89–2.12 s | 2.3–2.6 s | 45 kB |
  | 128 | **10** | 310–375 ms | 18–21 ms | 330–400 ms | 4.0 kB |
  | 1024 | **10** | 385–450 ms | 540–635 ms | 0.93–1.06 s | 56 kB |

  At the starting speed of 8, the 1024 encode took about **2 s, over the
  second**. Speed 9 took 0.93–1.03 s. Speed 10 encodes it in about 0.55 s,
  and by eye (each converted to PNG, at 1× and zoomed 3–5×) its pictures are
  as good as speed 8's at 1×: zoomed, slightly more texture and a trace of
  ringing beside a hard edge, for about a quarter more bytes. Quality 60
  smoothed the 1024 a little more, and 85 nearly doubled its bytes. **Settled:
  speed 10, quality 75, no `nasm`.** Whether `nasm` would let speed 8 under a
  second is unmeasured, and left to Sean.

  Decoding and resizing the 3000 × 3000 original (Lanczos3, about 200 ms of
  it) is now most of a small rung's cost, which "small rungs from a larger
  cached one" (§14, later) would cut.
- **It's a dependency change, so Sean builds.** (As built, it's the
  `thumbnails` crate's dependency; see phase 3's notes in §14.) Write the module in
  a scratch crate first, with its own `[workspace]`, the new dependency and
  the workspace's clippy lints. Get it compiling and tested there. Then move it
  in and hand over the build (see the memory "Verify backend deps in a scratch
  crate").
- **32-bit ARM (the Pi) is not a goal** (decision D17). If rav1e won't build
  for it, or is too slow there, that's dealt with when it comes up.

---

## 9. Lifecycle

**Two rules.**

1. **An attachment's record is its existence.** Deleting a record of
   `app.attachment` deletes its content and thumbnails, always, with no
   checkbox.
2. **Records elsewhere don't own attachments.** Several fields, tables and
   records can hold the same id. An attachment nothing holds is found by
   **collection**, never by deleting the record that last held it.

### 9.1 Deleting attachment records

When a `dml` request deletes records of `app.attachment`, their content and
thumbnail folders go too. That happens whether the deletion came from the
user's own query of `#/app/attachment` or from collection. It works like
`audio_removal.rs`:

- each attachment's content is renamed aside before the commit, and restored
  if the commit fails;
- after the commit, the content is removed, and its thumbnail folder with it;
- content already gone from disk is skipped.

There's no request flag for this, as there is for audio files. It always
happens.

The DML API already refuses a delete that leaves a link dangling. So deleting
an attachment that a field still holds needs the referencing choice the
planner already offers: empty the field, or delete the record.

### 9.2 The delete planner

`record/deletePlan.ts` offers, for each outgoing relationship, to delete
"orphans": targets that nothing refers to *through that relationship* any
more. **That choice must not be offered for a relationship into
`/app/attachment`.** Skip those in the outgoing pass.

Two reasons:

- **Its count misleads.** It counts referrers through one relationship, while
  an attachment can be shared across many. `album.cover` and `artist.picture`
  can hold the same id.
- **Its consequences are wrong.** Deleting an album could otherwise either
  fail in the DML API, or cascade into offering to empty an artist's picture.

Collection handles unreferenced attachments instead.

### 9.3 Collection

**When it runs:**

- at server start, after migrations and before the server accepts requests;
- then every 24 hours, on a timer.

`collect_attachments` in `attachments.rs`. The database part runs under
`AppState::write`, so no upload's insert can interleave with it.

1. **Check the relationships.**
   - Read every `metadata.relationship` row whose target is `app.attachment`.
   - If any names a table or column that doesn't exist, **skip steps 2–3**
     and log a warning naming it. A column renamed from a DuckDB client leaves
     such a row. Collecting then would take that column's attachments for
     unreferenced.
2. **Find unreferenced records.** These are records added more than **7 days**
   ago that no relationship's column holds: one `DELETE … WHERE added <
   now() - INTERVAL 7 DAY AND NOT EXISTS (…) AND NOT EXISTS (…)`, with one
   `NOT EXISTS` per relationship. The grace period covers an attachment
   uploaded into a form that hasn't been saved yet.
3. **Delete them as in §9.1,** except that content goes to
   `attachments/.trash/<id>` rather than being removed. Set its modified time
   to now on the way (`File::set_modified`), since a rename keeps the old one.
4. **Sweep the disk:**
   - content in `attachments/` with no record, modified more than a day ago,
     goes to `.trash`;
   - `.incoming/` entries more than a day old are removed;
   - in `thumbnails/`, folders of other versions are removed, and so are id
     folders whose content isn't in `attachments/`;
   - `.trash` entries modified more than **30 days** ago are removed.
5. **Log a summary:** records collected, content trashed, bytes freed.

The trash is there for a database restored from a backup older than its
attachments. It references content that collection has since thrown away. For
30 days, moving the content back by hand (`.trash/<id>` to `<id[0..2]>/<id>`)
restores it, and so does uploading the same content again.

**Accepted gap.** Suppose all of these happen:

1. content first added over 7 days ago is unreferenced;
2. it's uploaded again into a form;
3. the server restarts before that form is saved.

Collection then removes it, and the saved field shows "Attachment missing"
until the user uploads it again. The user still has the content, so nothing is
lost, and this needs all three at once.

---

## 10. The frontend's record editor and Data structure page

**New pure modules (no React, no store):**

- **`query/attachments.ts`:**
  - `isAttachmentColumn(column)`;
  - `THUMBNAIL_RUNGS` and `thumbnailRung(px)`;
  - `thumbnailUrl(id, rung)`, `contentUrl(id, download?)`;
  - `downloadName(recordTitle, fieldLabel)`;
  - `mimeLabel(mime)`, which gives "JPEG image", "PDF document" and so on;
  - `isDrawableImage(mime)`;
  - `formatBytes(n)`, unless one exists already.
- **`api/attachment.ts`:**
  - `loadAttachments(ids)`, raw SQL over `app.attachment`, `::text` where
    needed;
  - the upload's response parsing.

**The upload goes through `AppEnv`** (`stores/env.ts`):

```ts
uploadAttachment(
  content: Blob,
  onProgress: (sent: number, total: number) => void,
  signal: AbortSignal,
): Promise<AttachmentRow>
```

- It uses `XMLHttpRequest`, since `fetch` reports no upload progress.
- Store tests fake it, and the harness's `mockApi.ts` answers it with a canned
  row.

**Record form** (`query/recordForm.ts`, `stores/recordForm/`):

- `AttachmentField { kind: "attachment"; key; label; column; nullable }` joins
  `FormField` and `DataField`.
- `buildFormFields` makes one, in place of a scalar link field, for a link
  whose target is `/app/attachment` (§5.2). It finds that link like any other,
  since phase 0 has it work over `allTables`.
- Its value is text. Saving, bulk editing, varied values, the modified star
  and undo all go through the paths a primitive field's value takes. Check
  every `switch` on `field.kind`. The compiler will find most of them.
- The form loads the attachments its records hold after the record itself, in
  one `loadAttachments` call. It keeps them in the form's state, keyed by id,
  and an upload's response is merged into the same place.
- The upload in progress lives in the form's state: field key, sent, total
  and status. The `AbortController` lives in the actions closure, not in
  state.

**Components** (`components/record/`):

- `AttachmentValue.tsx`, for the states of §4.2, and the drop target:
  - `dragover` and `drop` listeners take the first item of
    `dataTransfer.files`;
  - the target gets an accent outline while something is dragged over it.
- `AttachmentLightbox.tsx`, through `createPortal(…, document.body)`.
- Upload uses a hidden `<input type="file">`. There's no `accept`: any type
  can be attached.

**Data structure page:**

- `query/ddl.ts`: an attachment choice in the column draft. Add it outside
  `COLUMN_TYPES`, since it isn't a SQL type, and make it the draft's
  `link: "/app/attachment"`. Then:
  - `addColumnOperation` makes the §4.1 operation;
  - `columnChangeOperations` handles changing to and from it.
- `SchemaDialogs.tsx`: Attachment in the type select, hiding Links to,
  Required and Default when chosen.
- `FieldNodes.tsx`: the icon. `icons.tsx`: `Icons.Attachment`.

**Kitchen sink:** add the upload progress bar (accent) and the drop target's
outline to `KitchenSink.tsx`, and update its baselines.

---

## 11. Thumbnails in query results

Phase 4.

### 11.1 From a cell to a thumbnail

A cell's value is the attachment's id, and that's all the URL needs:
`thumbnailUrl(value, rung)`. The grid needs no lookup and the server no
database. A value that isn't 64 lowercase hex characters draws the missing
glyph with no request.

### 11.2 When a column shows thumbnails

| The column's annotation | What's drawn |
| --- | --- |
| no `formatter` key, and its lineage traces to attachment fields only | thumbnails, with every default |
| `formatter:{type:thumbnail …}` | thumbnails, as the annotation says. Works for any expression that yields ids: `#/app/attachment $id @{formatter:{type:thumbnail}}`. |
| `formatter:none` | the raw value, as text. Also suppresses any other default formatting a column would get. |
| any other `formatter` | that formatter, as now |

"Traces to attachment fields only" means two things:

- **At least one source.** The output column's `ColumnSources` has one or more
  entries.
- **Every source is an attachment field.** Each is a table's column that
  `isAttachmentColumn` holds for, looked up in `allTables`.

So `$cover` and `$album.cover` qualify, and `$cover.id`, which traces to
`app.attachment.id`, does not (§5.2). Neither does a list
(`$#album.cover%list`), which `isList` marks: until lists are drawn (§4.4), a
list column stays text.

**The default needs lineage before the layout.** Lineage
(`analyzeLineage` in `stores/app/actions.ts`) runs today after the rows land,
off the critical path. Waiting for it would make the rows land at text height,
then jump.

- **When the schema has at least one attachment field:**
  - start the analysis when the query is *sent*, from its SQL, rather than
    when its rows arrive;
  - land the rows together with the lineage;
  - lineage that fails (`undefined`) means no default thumbnails.
- **When it has none,** nothing changes and nothing waits.

The analysis takes milliseconds and the query takes a round trip, so in
practice it won't hold the rows up. The run token guards it as now.

### 11.3 The annotation

```qd
#album $cover @{formatter:{type:thumbnail size:48 fit:cover}} $title $year
#track $album.cover @{formatter:{type:thumbnail place:right}} $title
#album $cover @{formatter:none} $title
```

| Key | Values | Default | Means |
| --- | --- | --- | --- |
| `type` | `thumbnail` | — | this formatter |
| `size` | a number, CSS px | `40` | the side of the box the thumbnail fits |
| `fit` | `contain`, `cover` | `contain` | `contain` shows the whole picture centred in the box. `cover` fills the box and crops what overflows. |
| `place` | `left`, `right`, `inline` | `left` | where the box goes (§11.4) |

`formatter:none` is the bare string `none`. In Querydown's annotation syntax
that's the string `"none"`.

**`query/format.ts`:**

- `parseFormatter` takes the string `none` and gives `{ type: "none" }`;
- it gives `{ type: "thumbnail", size, fit, place }` for the object;
- out-of-range values fall back to the defaults: a `size` under 16 or over 512
  is taken as 40.

**`ANNOTATION_SCHEMA`** (`query/columns.ts`) gains the `thumbnail` type and
its keys, with descriptions. `formatter` becomes `anyOf` the object or `{
const: "none" }`, so the editors complete them.

`ColumnMetadata` resolves an attachment column's default to the thumbnail
formatter, so the grid never has to tell the two cases apart.

### 11.4 Layout

**`place: left` (the default) or `right`:**

- **The column leaves the line flow.** Its box sits in a slot at the row's
  edge, spanning the row's height, centred vertically.
- **The other columns lay out in the width that's left:** `avail` less each
  slot's size and a `COL_GAP`, over as many lines as they need. Their block is
  centred vertically against the slot.
- **Several thumbnail columns** on one side sit side by side, in query order.
- **The row's height** is `max(content height, tallest slot) + 2 × ROW_PAD_Y`.
  It's the same for every row, so windowing is untouched.

```
┌──────┐  Kind of Blue                              1959
│ 40px │  Miles Davis                        5 tracks · 45:44
└──────┘
```

**`place: inline`:** the column stays in the flow as a cell of fixed width
(`min = max = size`). Its line's height is at least `size`.

**Where the code goes:**

- Split this out of `canvasGrid.ts`'s `relayout` into a pure function beside
  `computeFieldLayout` in `query/fieldLayout.ts`, so it's unit-tested. Given
  column sizes and slot sizes, it returns placements, slot rectangles and the
  row height.
- `EmbeddedRecord.tsx` shares this layout, but it's left for later (§4.4).

**Drawing:**

- Clip to the box with a 3 px rounded rectangle (`roundRectPath`).
- For `contain`, draw the bitmap scaled into the box, centred. For `cover`,
  scale it to cover the box and let the clip crop.
- **Before a thumbnail arrives,** draw the box filled with a neutral
  placeholder colour from the theme (refreshed in `refreshTheme`).
- **A `NULL`** draws nothing, but the box keeps its place, so text lines up
  across rows.
- **A `404`, or an id that isn't valid,** draws a small "missing" glyph in
  the box.
- **A `415`** draws a document glyph: a PDF one when the body says
  `application/pdf`, a generic one otherwise. The glyphs are `Path2D`s in
  the loader's module.
- **A click** on a thumbnail is the row's ordinary click.

### 11.5 Resolution

The user writes CSS pixels. The grid asks for:

- **`contain`:** `thumbnailRung(size × devicePixelRatio)`;
- **`cover`:** one rung higher. That's sharp for anything up to 2:1. A picture
  more elongated than that is a little soft when cropped.

No annotation is about resolution.

### 11.6 Loading thumbnails into the canvas

A framework-free loader, `grid/thumbnails.ts`, handed to the grid
(`setThumbnailLoader`) so that stories and tests inject their own:

- **A cache:** URL → `ImageBitmap` (`createImageBitmap(blob)` decodes off the
  main thread).
  - It holds the 500 most recently used.
  - Evicted bitmaps are `close()`d.
  - It also remembers `404` and `415` answers, with the glyph to draw for each.
- **What's requested:**
  - the visible rows plus one screen below and above, nearest first;
  - nothing while a fling moves faster than about a screen per 100 ms, so
    loading starts when the scroll slows;
  - rows that scroll away before their request starts are dropped from the
    queue.
- **At most 4 requests in flight.** Over HTTP/1.1 a browser opens 6
  connections to a host. The event stream holds one and playback another, and
  a play request mustn't queue behind thumbnails.
- **The grid redraws** (`requestDraw`) as each thumbnail arrives.
- **`idle(): Promise<void>`** resolves when nothing is queued or in flight.
  The harness awaits it before a snapshot.

The browser's HTTP cache does the rest, since the URLs are immutable. The
service worker doesn't answer `/api`, so thumbnails aren't offline.

---

## 12. Tests

Phase 0's are in §3.4.

**Backend** (`cargo test -p backend`, phases 1 and 3):

- **Upload:** stores the content under its hash.
  - Answers the row.
  - The same content again answers the same row and stores nothing new.
  - An empty body is `400`.
  - Too large is `413`, both by `Content-Length` and mid-stream, with nothing
    left in `.incoming`.
  - Content restored after it had gone from disk.
- **Sniffing:** each signature, the browser's type as a fallback, and
  `application/octet-stream` last.
- **Content:**
  - an id of the wrong form is `404`, and so is a missing record or missing
    content;
  - `Range` gives `206` and `416`;
  - `If-None-Match` gives `304`;
  - each header of §7.2;
  - an `image/svg+xml` record is served as `application/octet-stream` with
    `attachment`;
  - `download` is sanitized and gets its extension.
- **Thumbnail:**
  - each status of §7.3;
  - fit with no enlargement;
  - EXIF orientation;
  - transparency kept;
  - the cache is hit the second time, which a counter shows;
  - the `failed` marker;
  - two concurrent requests make one encode.
- **`dml`:**
  - deleting attachment records removes their content and thumbnails;
  - a failing commit restores them;
  - deleting one a field still holds is refused, as any dangling link is.
- **Collection:**
  - the grace period;
  - a reference through each of two relationships keeps an attachment;
  - a dangling relationship row skips the database part;
  - the trash and its expiry;
  - the sweep of unrecorded content and stale `.incoming` entries.
- **Scanner:** a `.flac` under `<db-dir>` isn't scanned.
- **The locked list** and `TABLE_TOPICS` tests pass with the new table.

**Vitest:**

- `query/attachments.ts`;
- `parseFormatter`'s `none` and `thumbnail`;
- the slot layout function;
- `buildFormFields` making an attachment field from a link into `app`;
- `ddl.ts`'s operations for the Attachment choice;
- the planner skipping orphans into `/app/attachment`;
- the "traces to attachment fields only" rule;
- the form's upload actions against a fake `uploadAttachment`.

**Harness stories and snapshots:**

- `attachment-field/<state>` for each state of §4.2;
- `attachment-lightbox/image`;
- `schema-dialog/new-column-attachment` (singular, as the other
  `schema-dialog/*` stories are);
- in phase 4, `results/thumbnails-left`, `-right`, `-inline` and `-cover`.

The canned picture (`src/dev/harness/attachments/cover.png`) can't come from
`mockApi.ts`: it patches `fetch`, and an `<img>` never goes through it. The
dev server serves it instead (`harnessAttachments` in `vite.config.ts`), for
requests from `harness.html` to the fixture's id, at both the content and the
thumbnail routes. `mockApi.ts` answers the SQL reading `app.attachment` and
stands in for the upload (`stubUploadAttachment`).

**E2E**, one journey per phase where the server's answer is what's tested:

- **Phase 2,** `attachments.spec.ts`:
  1. Make an attachment field `cover` on `album` from the Data structure page.
  2. Open an album in the record editor and upload `assets/cover.png`
     (`setInputFiles`).
  3. Save and reload. The field shows the image and its dimensions.
  4. Download it, and check the bytes equal the upload's.
  5. Upload the same image into a second album and check, with `db.query`,
     that there's one `app.attachment` row.

  `assets/cover.png` is a test asset, not part of the sample library.
- **Phase 4:** a query of tracks shows their album's cover. Arrange the field
  and the attachment through the API. This spec spends one pixel snapshot of
  the region.

---

## 13. Where the code changes

| Area | Files |
| --- | --- |
| Phase 0 | `stores/recordForm/model.ts`, `RecordEditorPanel.tsx`, `structure/FieldNodes.tsx`, `query/recordData.ts`, `record/formSave.ts`, `stores/app/actions.ts` (save → reload live data; descriptors), `query/computedColumns.ts` and `query/tableSettings.ts` (playlist name and displays), `backend/src/ddl.rs` (`multi_link` carries), `api-schema/src/lib.rs` (`MultiLink` docs), `dev/recordFixture.ts` (§3.3) |
| Migration | `backend/src/migrations/0025.sql`, `db.rs` (`MIGRATIONS`) |
| Locked list, API types | `api-schema/src/locked.rs`, `api-schema/src/lib.rs` (`AttachmentRow`), `cargo xtask gen-api` → `api-client/` |
| Routes, store, thumbnails, collection | `backend/src/attachments.rs` (new), `server.rs` (`router`, `AppState`), `lib.rs` |
| CLI | `radiocrate/src/main.rs`, `backend/src/main.rs` (`--max-upload-size`); startup calls collection, and phase 3's dimension backfill |
| DML | `backend/src/dml.rs` (`TABLE_TOPICS`, removing attachment content on delete) |
| Scanner | `backend/src/scanner/classify.rs` (skip `<db-dir>`) and whatever passes it in |
| Dependencies (phase 3 only) | `backend/Cargo.toml`; Sean builds |
| Names | `frontend/src/query/entityNames.ts`, `query/appTables.ts` |
| Pure helpers | `query/attachments.ts` (new), `api/attachment.ts` (new) |
| Env | `stores/env.ts` (`uploadAttachment`), its real implementation and fakes, `dev/harness/mockApi.ts` |
| Record form | `query/recordForm.ts`, `stores/recordForm/*`, `components/record/AttachmentValue.tsx`, `AttachmentLightbox.tsx`, `RecordFields.tsx` |
| Data structure | `query/ddl.ts`, `components/SchemaDialogs.tsx`, `components/structure/FieldNodes.tsx`, `icons.tsx` |
| Delete planner | `record/deletePlan.ts` |
| Results (phase 4) | `query/format.ts`, `query/columns.ts` (`ANNOTATION_SCHEMA`, defaults), `query/fieldLayout.ts`, `grid/canvasGrid.ts`, `grid/thumbnails.ts` (new), `stores/app/actions.ts` (lineage timing) |
| Docs | `DEVELOPMENT.md` gets an "Attachments" section: the store, the routes, collection, and the terminology rule |

The app's other rules still apply:

- inserts into `app.attachment` name their columns;
- icon-only buttons are `IconButton`s or use `useTooltip`;
- the record editor's View and Download name no command, since none exists.

---

## 14. Phases

Each phase ends working, tested and committed.

**0. The record editor across schemas (frontend, plus `ddl.rs`'s
`multi_link` carries; no new dependencies).**

- Everything in §3.3.
- Its tests, in §3.4.

Done when a track's form lists its playlist entries, with their playlists by
name, and an edit to one saves. Phase 0 can land and ship before any
attachment code exists.

**1. The store (backend; no new dependencies, so cargo stays runnable).**

- Migration 0025 and the names (§5.1).
- Upload and content routes, and `--max-upload-size`.
- `dml`'s deletion of attachment content.
- Collection and the sweep.
- The scanner skip.
- Its tests.

Done when `cargo test -p backend` covers §12's backend items for these, and a
`curl` upload and download round-trips against `cargo xtask e2e-build`'s
binary.

**2. The attachment field (frontend).**

- The record editor field, upload when chosen, the lightbox (on originals),
  and download.
- The Data structure page's Attachment type.
- The planner change.
- Stories, snapshots, kitchen sink, and the phase 2 E2E journey.

Done when the E2E journey passes.

**As built** (2026-11-29). Where phase 2 settled what the sections above left
open, or departs from them:

- **Dimensions before phase 3.** The server records no width or height yet,
  so the field and the lightbox show the dimensions the picture measured as
  it loaded (`naturalWidth`), for a record without them.
- **View** is offered for the images the browser draws (JPEG, PNG, GIF,
  WebP, AVIF) and for PDFs. BMP and TIFF wait for phase 3's thumbnails.
- **Records that disagree.** The field reads "N different attachments" and
  expands, as other varied fields do, into the attachments they hold, each
  with how many records hold it and "Use this attachment for all records".
  Upload and Remove aren't offered on it: the form edits a field the records
  disagree on only through those values (`selectBeyondBulk`).
- **The field's context menu** has "Remove attachment" and "Copy id", then
  the column's own entries. Upload, View and Download are buttons in the
  value.
- **A refused upload's message** has a × that dismisses it; the next upload
  clears it too.
- **Uploads are kept per field** (`FormState.uploads`, by field item id), so
  two fields can upload at once. Reset and disposing the form abort them.
- **`formatBytes`** is its own, in decimal units, as the upload limit is
  given; `log/log.ts`'s counts in binary ones.
- **Embedded record previews** never pick an attachment field's columns
  (`cover.mime`) to show.
- **`linkTargets`** offered tables of every schema, so it now leaves
  `/app/attachment` out. The Attachment type is disabled on a primary-key
  column, which can't be nullable.
- **The E2E browser runs under a UTF-8 locale** (`attachments.spec.ts`):
  in the container's bare C locale, Chromium names a download whose name
  holds a non-ASCII character (the en dash) "download", whatever the
  `Content-Disposition` says.
- **Phase 3 hooks:** the field's `<img>` and the lightbox's take
  `contentUrl(id)` in `AttachmentValue.tsx` (`HeldAttachment`,
  `AttachmentSummary`) and `AttachmentLightbox.tsx`'s `src`. Phase 3 points
  them at `thumbnailUrl(id, thumbnailRung(…))`.

**3. Thumbnails (backend; dependency change: Sean builds).**

- The module, prototyped in a scratch crate first.
- The thumbnail route.
- Width and height at upload, and the startup backfill.
- The record editor and lightbox switched to thumbnail URLs.

Ends with:

- encode timings for 128 and 1024 on the release build, written into §8.5;
- the speed and quality settled.

**As built** (2026-11-29). Where phase 3 settled what the sections above left
open, or departs from them:

- **Speed 10, not 8** (§8.5): at 8 a 1024 encode took about 2 s without
  `nasm`; at 10 it takes about 0.55 s and looks the same at 1×. Quality stays
  75. `nasm` isn't added.
- **A crate, not a module:** `thumbnails/` (a workspace member), holding what's
  decodable, the dimensions, decoding and fitting, encoding, and the
  `Thumbnailer` (the semaphore, the in-flight map of `watch` channels, the
  `failed` marker and the cache's writes). It has no database or HTTP in it, so
  it was prototyped whole in a scratch crate and moved in with only its
  visibility changed. `THUMBNAIL_VERSION` moved there, beside the settings and
  their timings. **Why a crate:** the E2E server is a debug build, and there a
  1000 × 1000 encode took 15–22 s (0.67 s in release), which failed the phase 2
  journey under two workers. `ravif`'s `encode_rgb` is `#[inline]`, so it and
  all of rav1e's `Pixel`-generic code are compiled into the crate calling it:
  optimizing every dependency left it at 13–16 s, and only optimizing the
  caller as well brought it down. The workspace's `Cargo.toml` now gives
  `thumbnails` and `image`, `ravif`, `rav1e`, `v_frame`, `zune-jpeg`, `png` and
  `fdeflate` opt-level 3 in dev, as it does `libduckdb-sys`: about 1.1 s, with
  the backend still at -O0. The backend has `image` as a dev-dependency, for
  its tests' pictures.
  The route (`attachments::thumbnail`) checks, in order: the id's form (`404`),
  the size (`400`), the content on disk (`404`), `If-None-Match` (`304`), the
  sniffed type (`415`), then asks the `Thumbnailer`, which looks for the
  cached thumbnail and the `failed` marker under the in-flight map's lock
  before starting a job. A job is a task of its own, so a request that goes
  away leaves it running. A failure other than decoding (the cache can't be
  written) is `500`, with no marker.
- **The tests' counter** counts decodes, which a failed decode is too.
- **Dimensions at upload** are read for content sniffed as one of the
  decodable types, from the stored content after it's placed. Content already
  recorded without them keeps its record (`ON CONFLICT DO NOTHING`) until the
  next startup's backfill.
- **The backfill** (`backfill_dimensions`) runs at startup, after collection
  and before the server takes requests, in both binaries. It reads the records
  of `image/*` without a width or height, sniffs each one's content, reads the
  header of the decodable ones, and writes them in one `AppState::write`.
- **The field's picture** is the `64 × devicePixelRatio` rung's thumbnail.
  When it fails to load (content gone, or not decodable), the field falls back
  to the original if the browser draws it, whose failing in turn is
  "Attachment missing"; otherwise to the type's icon. So BMP or TIFF content
  gone from disk shows its icon rather than "Attachment missing". The
  distinct-values list (`AttachmentSummary`) shows the 24 px rung, and the
  icon if it fails.
- **The lightbox** (`lightboxPictures`) reads the viewport once, when it
  opens. It loads the original in a hidden `<img>` and swaps it in on load;
  when the record has no dimensions it swaps it in regardless. If the
  thumbnail fails, the original is shown at once.
- **Measuring the picture** stays only for an original shown in the field or
  the lightbox (an AVIF, or an image whose thumbnail failed), whose record has
  no dimensions; a thumbnail's natural size is never taken for the image's.
- **View** is now offered for BMP and TIFF too, which the lightbox shows by
  their thumbnails alone.
- **The harness** serves `cover.png` for every thumbnail size as well as the
  content, and the fixture's cover record now has its dimensions (240 × 240),
  as an upload's would.
- **Phase 2's E2E journey** also checks the field's picture is the 64 px
  thumbnail, drawn by the browser at 64 × 43, and that the lightbox shows the
  2048 rung at the picture's own 300 × 200.

**4. Thumbnails in results.**

- The formatter and `formatter:none`, and `ANNOTATION_SCHEMA`.
- The lineage default and its timing.
- The slot layout, the loader and drawing.
- Stories and the phase 4 E2E.

Done when `#track $album.cover $title` shows covers with no annotation.

**As built** (2026-11-29). Where phase 4 settled what the sections above left
open, or departs from them:

- **The default** goes through `resolveColumnMetadata(annotation,
  attachment)` in `query/columns.ts` (`columnMetadataFromAnnotation` keeps
  its one argument, since it's passed to `map`). `buildResultFromArrow` and
  `reannotateResult` take the set of attachment columns
  (`attachmentColumns` in `query/attachments.ts`, beside
  `hasAttachmentFields` and `tracesToAttachmentFields`) and apply it to scalar
  columns only. A `formatter` the annotation names but that doesn't parse
  (`{type:bogus}`) counts as named: no thumbnails.
- **Lineage timing:** `runPage` starts `analyzeColumnSources` as soon as it
  has compiled, when `hasAttachmentFields(schema.allTables)`, awaits it after
  `runSql`, and lands the rows, then the mapping (`landLineage`, split out of
  `analyzeLineage`) in the same pass, the mapping under the run token. An
  edit that keeps the rows on screen (same SQL) reuses the last run's
  attachment columns, cached by SQL (`lastAttachmentColumns`), rather than
  waiting on the analysis.
- **`formatter:none`** keeps the prefix and suffix, which are annotations,
  not defaults. Neither `none` nor `thumbnail` counts as formatting for the
  export dialog's display-or-raw choice (`hasFormatting`); a thumbnail
  column's text, wherever it's shown as text, is the id.
- **The layout function** is `computeRowLayout(flowColumns, slots, metrics)`
  (with `createRowLayoutMemo`) in `query/fieldLayout.ts`. A flow column
  carries its line's height, so the grid passes in the font's, a pill
  column's and an inline thumbnail's. `lineTops` are now measured from the
  row's top, padding and centring included. A row of slots alone gets no
  empty line's height. An inline box sits in its cell as the column's `align`
  places text, since the cell can be wider than `size` when the line has
  room to spare.
- **The placeholder** is `--edge` at 30%, as the record editor's field fills
  its own box (`bg-edge/30`). That's no new token, so the kitchen sink is
  unchanged. A glyph sits on the same fill, in `--ink-weak`, at 60% of the
  box and at most 24 px: the record editor's Material Symbols paths
  (`broken-image`, `picture-as-pdf`, `draft`).
- **The loader** (`grid/thumbnails.ts`) is `get(url)`, `want(client, urls,
  onLoad)`, which replaces that grid's queue, `forget(client)` and `idle()`.
  The app's grids share one (`thumbnailLoader()`), which `QueryResults` hands
  to its grid. Any answer but `200` and `415`, such as a `5xx`, a network
  failure or content that won't decode, is remembered as missing for the
  page's life. Every grid hears of every arrival and redraws.
- **What's requested:** the grid calls `want` on every draw, with the visible
  rows, then a screen's worth below and above, alternating, nearest first.
  While a fling is faster than a screen per 100 ms, it wants nothing.
- **The harness** exposes the shared loader as `window.__thumbnails`. Its dev
  server also serves `wide.png` (480 × 160, `ATTACHMENT_IDS.wide`), a `415`
  naming `application/pdf` for the booklet's thumbnail, and a `404` for
  `gone`. The four stories show five albums: a square picture, the wide one,
  the PDF, none and one gone. `-inline` puts the column after the title, at
  `size:32`; `-cover` uses `size:48`.
- **The E2E journey** (`thumbnails.spec.ts`) arranges the field, the upload,
  Rumours's cover and a saved query of Rumours's and Thriller's tracks
  through the API. It checks that the column resolved to the default
  thumbnail formatter, and that the 64 px rung came back as an AVIF. Its
  pixel baseline, of the grid's canvas, is the suite's third of 12.

**Later, not planned here:** everything in §4.4, plus:

- making small rungs from a larger cached one rather than from the original,
  if encoding proves slow;
- a field-level default `size` beside `metadata.field`'s display and sorting;
- a tile view (`\\\{view:tiles}`);
- `shape:circle`, for artist pictures.

---

## 15. Decision log

Each entry gives the question, what was considered, what was decided, and why.
"Sean" marks his decisions. Those without it were leanings in the first draft,
which Sean accepted as a whole ("unless I've said otherwise, I agree").

**D1. What it's called.** *Sean.*
- **Considered:** "file" and "file field", the brief's word, and
  "attachment".
- **Decided:** **attachment** and **attachment field**, in code and in copy
  (§2).
- **Why:** "file" already means an audio file and the `file` table.

**D2. Where the content lives.**
- **Considered:** `BLOB`s in DuckDB, and files on disk.
- **Decided:** **on disk.**
- **Why:** every write here is followed by a `CHECKPOINT`, and a result
  selecting the column would carry megabytes through Arrow. The database would
  also grow by every upload and never shrink. The brief asked for disk too.

**D3. Which folder.**
- **Considered:** `.radiocrate` in the collection, literally, and the database
  directory.
- **Decided:** **`<db-dir>`**, which is `.radiocrate` unless `--db-dir` says
  otherwise.
- **Why:** a database kept off the collection keeps its attachments with it,
  as `extensions` does.

**D4. Naming on disk.** *Sean.*
- **Considered:**
  - the content hash;
  - an id per upload;
  - a readable path (`album/cover/<record>.jpg`);
  - a folder per upload holding the original name.
- **Decided:** **the BLAKE3 hash, no extension, two levels of folder.**
- **Why:** importing embedded cover art is planned, and twelve tracks
  embedding one picture should store it once. A hash gives immutable URLs. It
  also lets the thumbnail route find everything without the database. BLAKE3
  is already a dependency, and `file.hash` uses it.
- **Rejected:**
  - a readable path, because `ddl` would have to move files on every rename,
    in step with a transaction that can roll back;
  - original names on disk, because user-supplied names make unsafe paths and
    an extension risks the scanner.

**D5. Storing names.** *Sean.*
- **Considered:** keeping the name each upload came with, and keeping none.
- **Decided:** **keep none.** Downloads get a made-up name (§7.2).
- **Why:** there's no concrete use for it yet, and leaving it out lets the
  hash be the key. Two uploads of the same content under two names would
  otherwise need two records, or would lose one name.
- **If a name is ever needed,** it can go in a column of `app.attachment`,
  which then holds the first name seen. Or it can go on the referencing side:
  a column beside the field.

**D6. Metadata in DuckDB.**
- **Considered:**
  - none: the store holds bytes only;
  - a sidecar file beside each attachment;
  - metadata inside the row, as a `STRUCT`;
  - a table.
- **Decided:** **a table.**
- **Why:** the media type needs a home. A table makes it queryable
  (`cover.width:<500`, `#/app/attachment mime:pdf`) and gives the field
  something to link to. That makes the field a link the app already
  understands.
- **Rejected:**
  - a struct, because the record editor and DML deal in text values, and a
    struct can't be a key;
  - a sidecar, because it's invisible to queries.

**D7. The key.** *Sean, that it's the hash.*
- **Considered:** a UUID per upload, the hash as `BLOB` (as `file.hash`), and
  the hash as hex `VARCHAR`.
- **Decided:** **hex `VARCHAR` named `id`**, with a `CHECK`.
- **Why:** the value travels as text everywhere: DML, URLs, Querydown
  (`cover.id:="9c41…"`), CSV export and the record editor. 32 extra bytes a
  row doesn't matter.
- **The name `id`** is every app table's convention, and it's what Sean
  called it. `hash` is the alternative if that reads better.

**D8. The column's type, and how introspection tells an attachment field
apart.**
- **Considered:**
  - `VARCHAR` plus a marker table (`metadata.file_field`);
  - a `STRUCT` recognized by its shape;
  - a column comment;
  - a named type (`CREATE TYPE … AS VARCHAR`);
  - a name convention;
  - a value prefix;
  - a link to the attachment table.
- **Decided:** **a link.** The column takes the key's type, `VARCHAR`, and the
  relationship row is the marker.
- **Why:** the link already exists, with introspection, rename and drop
  handling, and a `ddl` operation. It needs nothing new.
- **Rejected:**
  - a named type, because DuckDB erases the alias and the catalog reports
    plain `VARCHAR` (probed);
  - a comment, because `ddl.rs`'s `rebuild` doesn't carry comments and
    `CREATE TABLE … AS` drops them (probed). It would also be a second place
    for column facts;
  - a name convention, because migration 0019 removed the last one on
    purpose;
  - a value prefix, because an empty column says nothing.
- **Cost:** like any relationship, the link breaks when the column is renamed
  from a DuckDB client. §9.3 step 1 keeps that from losing data.

**D9. Which schema.** *Sean.*
- **Considered:** `main` and `app`.
- **Decided:** **`app.attachment`**, `#/app/attachment` in Querydown.
- **Why:** `main` is where the user makes tables now, so a migration there
  could collide with one of theirs.
- **Checked:** a link from `main` into `app` compiles and joins in Querydown,
  and lineage traces through it (§5.2).
- **What it needed:** the record form follows links only within `main`, so it
  couldn't see this one. Phase 0 (§3) makes it follow links across schemas
  (decision D26), rather than special-casing this one link.

**D10. When content is uploaded.** *Sean.*
- **Considered:** when it's chosen, and on Save.
- **Decided:** **when chosen.**
- **Why:** progress shows where the user acted, the form holds only plain
  data, and Save stays one `dml` request.
- **The cost:** a discarded form leaves an unreferenced attachment, which
  collection handles anyway.

**D11. Upload encoding.**
- **Considered:** `multipart/form-data`, and the raw body.
- **Decided:** **the raw body.**
- **Why:** there's one item and no name to send. Multipart would need axum's
  `multipart` feature, a `backend/Cargo.toml` change, for nothing.

**D12. Upload limit.** *Sean.*
- **Considered:** none, a fixed limit, and a flag.
- **Decided:** **`--max-upload-size`, in MB, default 100.**
- **Why:** it can be raised for a deployment without a proxy, and the default
  fits under Cloudflare's limit. Chunked uploads for larger content aren't
  attempted.

**D13. Working out the media type.**
- **Considered:**
  - the browser's type alone;
  - sniffing on every request;
  - sniffing once at upload, then the browser's type, then a guess from the
    extension.
- **Decided:** **sniff at upload, then the browser's type, then
  `application/octet-stream`.**
- **Why:** sniffing is authoritative for the types that decide anything:
  thumbnails and inline display. There's no extension guess, since there's no
  name.

**D14. What's shown inline.**
- **Decided:** **an allowlist of types that can't carry script** (§7.2), plus
  `nosniff` and `Content-Security-Policy: sandbox`. Everything else downloads.
- **Why:** attachments are served from the app's own origin, so inline HTML
  or SVG would run as the app.
- **SVG** downloads rather than showing. That's revisitable with a sanitizer
  or a separate origin.

**D15. The thumbnail size parameter.** *Sean.*
- **Considered:** any size, and a ladder.
- **Decided:** **the ladder 32–2048. Other sizes are refused, not rounded.**
- **Why:** a bounded number of cached files per attachment, and one URL per
  thumbnail. Clients ask for many slightly different sizes (a 48 px box is 48,
  72, 96 or 144 device pixels).

**D16. Fit.**
- **Considered:** cropping on the server, and padding.
- **Decided:** **fit inside the box, keep proportions, never enlarge.**
  Cropping for `fit:cover` happens in the browser.
- **Why:** one thumbnail per rung serves both fits. A server `crop` parameter
  can come later if elongated covers look soft.

**D17. The encoder and platforms.** *Sean, on the Pi.*
- **Considered:** `image` with `ravif` (pure Rust), C encoders (libaom,
  SVT-AV1), and keeping 32-bit ARM a target.
- **Decided:** **`image` with `ravif`, no `nasm` at first. 32-bit ARM isn't a
  goal.**
- **Why:** Sean deploys to x86-64 and expects Pi deployments to be rare. A
  problem there is dealt with if and when it arises. Pure Rust keeps the
  build simple.

**D18. The thumbnail route and the database.**
- **Decided:** **it never reads the database.** It sniffs the content for its
  type.
- **Why:** a page of results asks for dozens at once, and the connection can
  be held by a query or a checkpoint. A hash-named store makes it possible.

**D19. Lifecycle.**
- **Considered:**
  - records own their attachment;
  - leaving unreferenced attachments alone (the first draft's lean, back when
    each upload had its own record);
  - collection.
- **Decided:** **deleting an attachment record always deletes its content.
  Unreferenced attachments are collected after 7 days, to a trash kept 30
  days. Collection stops if a relationship into `app.attachment` dangles. The
  delete planner offers no orphan choice into `app.attachment`.**
- **Why:** with deduplication, many records can hold one attachment, so none
  of them owns it.

**D20. Asking for thumbnails in Querydown.** *Sean.*
- **Considered:** a top-level key (`@{image:48}`), and a formatter type.
- **Decided:** **`formatter:{type:thumbnail …}`.**
- **Why:** `formatter` already means "how this column's values are drawn,
  chosen by type", and a column is drawn one way.
- **The type is called `thumbnail`** rather than `image`, because it draws a
  glyph for an attachment that isn't an image.

**D21. A column with no annotation.** *Sean.*
- **Considered:** show the raw id, as a link column does today, or show
  thumbnails.
- **Decided:** **thumbnails, by lineage.** `formatter:none` shows the raw
  value. `$cover.id` shows the id, since it traces to `app.attachment.id`.
- **Consequence:** lineage moves ahead of the layout when the schema has
  attachment fields (§11.2).

**D22. Connecting a cell to the thumbnail route.**
- **Considered:**
  - lineage alone;
  - an annotation, with the cell's value as the key;
  - a self-describing value (a struct or a prefix);
  - a URL by record key (`/api/records/album/{id}/cover/thumbnail`);
  - a URL built in SQL.
- **Decided:** **the cell's value is the id, and the URL is built from it.**
  Lineage or the annotation decides whether to draw it as a thumbnail.
- **Rejected:**
  - a URL by record key, because it reads the database per thumbnail and
    can't be cached forever;
  - a URL built in SQL, because it puts the API's shape into saved queries;
  - a self-describing value, because it forces the storage.

**D23. Layout in a row.** *Sean, on the default.*
- **Considered:** in the line flow, a slot beside the row, and a tile view.
- **Decided:** **a slot, at the left by default.** `place:right` and
  `place:inline` are options. Tiles come later.
- **Why:** in the flow, a cover makes its whole line tall, and the other
  columns wrap under it.

**D24. Resolution.**
- **Decided:** **CSS px × `devicePixelRatio`, rounded up the ladder, one rung
  more for `cover`.** No annotation is about resolution.

**D25. Edits to `app.attachment`'s records.** *Sean.*
- **Decided:** **not guarded for now.** The same holds for the scanner's
  `file` table. "DML permissions" in the application layer are planned
  separately.
- **Meanwhile:**
  - the `CHECK` keeps ids well formed;
  - responses take sizes from the disk;
  - the inline allowlist makes an edited `mime` harmless.

**D26. A record editor across schemas, in this spec.** *Sean asked for it.*
- **Considered:**
  - recognizing attachment fields by their link's name, outside the form's
    link handling (the previous revision);
  - a separate spec for the cross-schema refactor;
  - the refactor as phase 0 here.
- **Decided:** **phase 0 here** (§3).
- **Why:** attachment fields are its first user, and it removes their special
  case. It's small and self-contained, since the DML API, the delete planner,
  `metadata.field`'s keys and the app's table names are already
  schema-aware. It's useful by itself: a track's playlist entries.
- **If it grows,** it can move out unchanged. Nothing in §3 refers to
  attachments.

**D27. Which records a row of results offers to edit.**
- **Considered:** every table whose key the row carries, and `main`'s only,
  as now.
- **Decided:** **`main`'s only, unchanged.**
- **Why:** a playlist page's rows carry `app.playlist_track`'s key. Offering
  "Edit playlist track" beside "Edit track" on every row would be noise. The
  existing code says so on purpose. Records of other schemas are reached
  through a form.

**D28. Contextual queries outside `main`.**
- **Decided:** **not in phase 0.**
- **Why:** `contextual_query.table_name` has no schema column. Its `@id`
  prelude and seeded filters assume `main` too. Extending it means deciding
  between the qualified-name convention of D29 and a column. That's separate
  work, with no use for it yet.

**D29. How `metadata.field` names a related table in another schema.**
- **Considered:**
  - a `related_schema_name` field added to the `multi_link` struct;
  - the app's qualified name (`/app/playlist_track`) in `related_table_name`.
- **Decided:** **the qualified name.**
- **Why:** it's what `preset.base_table` already does, and what the frontend
  already writes. It needs no migration. Changing the union's struct would mean
  altering a column type on a table with an index (`field_key`), which DuckDB
  refuses, and rebuilding an app table is ruled out.
- **The cost:** `ddl.rs`'s carries have to compare qualified names (§3.3
  item 4).

**D30. Live data after a form save.**
- **Decided:** **reload the live data of each table a save writes**, as after
  a deletion.
- **Why:** the app's own writes aren't echoed. With other schemas in the form,
  a save can rename a playlist (`app.source`) and leave the explorer stale.

### Defaults chosen without being asked

Each is easy to change. None blocks implementation.

| Default | Value | Where |
| --- | --- | --- |
| Thumbnail size in results with no annotation | 40 px | §11.3 |
| `fit` | `contain` | §11.3 |
| Collection grace, trash retention | 7 days, 30 days | §9.3 |
| Thumbnail in the record editor | 64 px box | §4.2 |
| The key column's name | `id` | D7 |
| Thumbnail encoder | speed 8, quality 75, to tune in phase 3 | §8.3 |
| Loader | 500 bitmaps, 4 in flight | §11.6 |

No questions remain open.

---

## 16. What was checked, and what wasn't

**Checked:**

- **DuckDB 2.0.0** (the CLI, the version the backend bundles):
  - `CREATE TYPE x AS VARCHAR` is erased in `information_schema.columns`,
    `duckdb_columns()` and `typeof`;
  - a column comment survives `RENAME COLUMN` but not `CREATE TABLE … AS`;
  - `app.attachment`'s DDL as written in §5.1 works, its `CHECK` refuses a bad
    id, and `ON CONFLICT DO NOTHING` skips a repeated one;
  - `DEFAULT now()` gives a `TIMESTAMP`.
- **Querydown** (the vendored compiler, 8a8c792) and **track-lineage**, from a
  Bun probe: the four rows of §5.2's table.
- **`ddl.rs`:**
  - `addColumn` with a `link` takes the target key's type;
  - the target is read by schema and name, with no rule against `app`;
  - a locked table takes a nullable column.
- **`record/deletePlan.ts`:** orphans are counted through one relationship.
- **`dml.rs`:**
  - a delete that leaves a link dangling is refused;
  - `TABLE_TOPICS` lists every app table.
- **`buildFormFields`:** it finds links through `schemaLinks(tables)` over
  `main` only, which is what phase 0 changes. `query/recordData.ts` passes a
  record query's base to `compile_sections` unconverted, and `formSave.ts`
  writes `table: node.table` with no schema.
- **The seeded links** include `app.playlist_track.track → track`, which
  crosses schemas (migration 0019).
- **Querydown 8a8c792** compiles every phase 0 query probed: `$#/app/playlist_track`
  on a track, `$playlist.name` on an entry, and the computed column
  `#/app/playlist.name = #/app/source.name%min`.
- **`app.playlist_track`** orders by `position`, not `order`. So from a track,
  its entries aren't taken for a hand-ordered list, which would renumber them
  across playlists.
- **The scanner:** `get_audio_files` recurses into everything and goes by
  extension.
- **Lineage:** `analyzeLineage` runs after the rows land.
- **`image` 0.25.10's features** (`cargo info`), and `nasm` is installed
  nowhere.
- **In phase 1:**
  - **`ServeFile` sets no `ETag`** of its own (tower-http 0.6.8's
    `serve_dir/future.rs` writes `Content-Type`, `Accept-Ranges`,
    `Last-Modified`, `Content-Length` and `Content-Range`, never `ETag`), so
    ours doesn't clash.
  - **Chrome renders a PDF served with `Content-Security-Policy: sandbox`.**
    The memory was wrong. Playwright's bundled Chromium (149.0.7827.55,
    `channel: "chromium"`, headless, from `frontend/`) loaded its PDF viewer
    and drew the page for a PDF sent with `sandbox`, `inline` and `nosniff`:
    opened directly, in a same-origin `<iframe>` and in an `<object>`, just as
    for one without the header. So the PDF exemption is dropped: every content
    response carries `sandbox`. Firefox and Safari weren't tried.

- **In phase 3:**
  - **`image` 0.25.10** has `ImageDecoder::orientation` and
    `DynamicImage::apply_orientation` under those names
    (`images/dynimage.rs`), and `ImageReader::with_format`, `limits` and
    `into_decoder`. `Limits` is `#[non_exhaustive]`, so it's built from
    `Limits::default()` with its fields set.
  - **The AVIF encoder:** `AvifEncoder::new_with_speed_quality(w, speed,
    quality)`, then `ImageEncoder::write_image` with `Rgb8` or `Rgba8`. It
    encodes 8-bit and sets the alpha's quality to the colour's. `ravif` 0.13
    drops the alpha plane of an RGBA picture that's wholly opaque, so a
    thumbnail has one only where the picture has transparency.
  - **How fast `rav1e` encodes** on x86-64 without its assembly: §8.5.
  - **The resolved versions:** image 0.25.10, ravif 0.13.0, rav1e 0.8.1,
    zune-jpeg 0.5.15, png 0.18.1.

**Not checked:**

- How much the dependency adds to build time and binary size.
- `rav1e`'s speed with its assembly (`nasm`), and on the Pi.
- Cloudflare's 100 MB request limit, which is from memory.
