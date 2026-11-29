# File fields

**Status:** preliminary draft. It compares approaches and settles very little · **Date:** 2026-11-29

A **file field** is a new kind of field: one file attached to one record, in a
field the user made. The user adds it to a table on the Data structure page,
uploads a file into it from the record editor, sees a thumbnail if the file is
an image, and can view and download it.

The other kinds of field each stand on one thing: a column field on a DuckDB
column, a computed column on a Querydown expression, a contextual query on a
Querydown query. A file field stands on two: a **column in DuckDB**, which holds
a reference, and a **file on disk**, which the backend stores, serves and makes
thumbnails of. Most of this spec is about how those two halves are joined.

The first pass adds the capability only. RadioCrate itself gets no file fields
yet: cover art, artist pictures and scanned booklets are fields a user would
make with this, and what the design has to leave room for.

---

## 1. The short version

**Fixed by the brief:**

- The user makes a file field on the Data structure page, on any table. Its
  name is exactly the name of a column in DuckDB.
- The record editor uploads into it, shows a thumbnail for an image, opens a
  lightbox, and downloads.
- The uploaded files live in a subfolder of the `.radiocrate` folder.
- Thumbnails are made when first asked for, cached in a thumbnails folder,
  always AVIF, and sized to fit a square box whose side is a parameter.

**Open, and compared below:**

| Question | Options | Where I lean |
| --- | --- | --- |
| What is a file called on disk? (§4) | its content hash · an id per upload · a readable path · a folder per upload holding the original name | an id per upload, no extension |
| What does the column hold? (§5) | text · a `UUID` linking to a record about the file · a `STRUCT` | a `UUID` link |
| How is a file field told from another column of the same type? (§6) | a marker table · the link itself · a column comment · the type's shape · a name convention | the link itself |
| Is there metadata about each file in DuckDB? (§7) | none · a sidecar file · a table · inside the row | a table: `attachment` |
| How does a result cell become a thumbnail? (§11.1) | lineage · an annotation · a self-describing value · the record's key | an annotation, with the cell's value as the key |
| How does the user ask for a thumbnail and lay it out? (§11.2–11.3) | a top-level `image` key · a `formatter` type; in the line flow · in a slot beside the row · a tile view | a `formatter` type; a slot beside the row |

These aren't independent choices. They fall into three packages that hang
together (§8), and the lean in every row above is one package: **attachment
records**. A table of the app's own holds one record per uploaded file, a file
field is a column that *links* to it, and the file on disk is named by that
record's id.

```
 album                         attachment                    <db-dir>/
 ─────                         ──────────                    ─────────
 id                            id ───────────────────────▶   files/3f/3fa9….      the upload, as it came
 title                         name  "front.jpg"             thumbnails/v1/3f/3fa9…/128.avif
 cover ── link ──────────────▶ mime  "image/jpeg"                          └─ made on first request
 (the user's file field)       size, width, height, hash
```

---

## 2. What the user gets in the first pass

### 2.1 Making a file field

On the Data structure page, the dialog that adds a column gains **File** beside
the types it offers today (Text, Whole number, …, Id) and the choice to link to
a table. Choosing it asks for a name and nothing else. The result is a nullable
column of that name on the table.

It works on the app's own tables too. A locked table takes new columns like any
other, so a user can add `cover` to `album`. A file field is the user's column:
they can rename it and drop it.

### 2.2 The field in the record editor

A sixth kind of `FormField`, `file`. It holds the record's own data, so it's a
`DataField`, loaded with the record. What its value looks like:

| State | Shows |
| --- | --- |
| Empty | "Choose a file…", and the field is a drop target for a file dragged from the desktop |
| Uploading | the file's name, a progress bar, Cancel |
| An image | a thumbnail (about 64 px), the name, size and dimensions |
| Any other file | a file-type icon, the name and size |
| The file is missing on disk | the name, and a note that the file can't be found |
| Several records with different files (bulk edit) | "3 different files", as other varied values are shown |

Its actions: **View** (images only, at first), **Download**, **Replace…**,
**Remove**. Removing or replacing is an edit like any other: it gets the
modified star and happens on Save.

### 2.3 Lightbox and download

Clicking an image's thumbnail opens a lightbox: the image fitted to the
viewport, its name, a Download button, Escape to close. It shows a large
thumbnail at once and then swaps in the original where the browser can draw it
(§9.2). A PDF opens in a new browser tab instead, where the browser's own
viewer has room to work. Anything else only downloads.

Download saves the file under the name it was uploaded with.

### 2.4 Not in the first pass

- Thumbnails in query results. Designed here (§11) and built after the
  record editor works.
- More than one file in a field. "Several artist pictures" is a child table
  with a file field (`artist_picture`: a link to `artist`, a file field, an
  `order`), which the multi-record field already lists. No list-of-files type.
- Thumbnails of anything but raster images. A PDF's first page would be the
  next thing wanted; the API leaves room (§9.3).
- Cover art read from tags or from `cover.jpg` in a folder. That's an importer
  writing into the same store later.
- Any file field made by a migration.

---

## 3. The parts

Five things need deciding, and each has its own section:

1. **The store** (§4): where an upload sits on disk and what it's called.
2. **The reference** (§5): what the user's column holds to point at it.
3. **The marker** (§6): how introspection knows the column is a file field.
4. **The metadata** (§7): where a file's name, type and size are kept.
5. **The lifecycle** (§10): what happens to a file nothing points at any more.

Then the HTTP API (§9), which mostly follows from the first four, and query
results (§11), which is its own design problem.

One thing to settle before any of it: "the `.radiocrate` folder" is the
**database directory**, which is `.radiocrate` in the collection unless the
user passes `--db-dir`. The files should go wherever the database is
(`<db-dir>/files`, `<db-dir>/thumbnails`), as the library's `extensions` folder
already does, so that a database kept off the collection keeps its files with
it. The rest of this spec writes `<db-dir>`.

Why not store the files inside DuckDB as `BLOB`s? The brief rules it out, and
rightly: every write here is followed by a `CHECKPOINT`, a result that selects
the column would carry megabytes through Arrow, and the database file would
grow by every upload and never shrink.

---

## 4. The store: what a file is called on disk

| | A. Content hash | B. Id per upload | C. Readable path | D. Folder per upload, original name inside |
| --- | --- | --- | --- | --- |
| Example | `files/9c/9c41…e2` (BLAKE3) | `files/3f/3fa9…` (UUID) | `files/album/cover/<record id>.jpg` | `files/3f/3fa9…/Booklet.pdf` |
| Same file uploaded twice | stored once | stored twice | stored twice | stored twice |
| A file's content can change in place | no | no | yes | no |
| URL can be cached forever | yes | yes | no, needs revalidating | yes |
| Path from the reference, without the database | yes | yes | no | by listing a one-file folder |
| Original name survives without the database | no | no | no (could, with more rules) | yes |
| Renaming a table, column or record | nothing to do | nothing to do | files must be moved | nothing to do |
| Deleting a record's file | only when no other record shares it | when its record goes | when its record goes | when its record goes |
| Someone browsing the folder can make sense of it | no | no | yes | partly |

**A. Content hash.** The file is named by the BLAKE3 hash of its bytes (the
crate is already a dependency, and `file.hash` is one). Identical uploads
collapse into one file, which will matter if covers are ever imported from
tags: twelve tracks embedding the same picture make one file. It also proves a
file is intact. The costs: two records can share a file, so a file can only be
deleted by counting references, and "the name it was uploaded with" has no
single answer when the same bytes arrive under two names.

**B. Id per upload.** Each upload gets a fresh UUID and is stored under it.
One upload, one file, one owner. Deleting is simple. Replacing a file makes a
new id, so the bytes behind an id never change and its URLs are as cacheable as
a hash's. No deduplication, though the hash can still be *recorded* (§7) so
that duplicates can be found, or shared later.

**C. Readable path.** The file's place is derived from where it's attached.
It's the only layout a person could browse, and the only one where the column
could hold nothing at all. It's also the only one that breaks the app's rules
elsewhere: the `ddl` method would have to move files when a table or column is
renamed, in step with a transaction that can roll back; a table with a
composite key or none has no obvious file name; and "does this album have a
cover?" stops being a `NULL` test. If browsable files matter, I'd rather offer
them as an *export* (write out `Artist/Album/cover.jpg`) than as the store.

**D. Folder per upload.** B, with the original file name kept on disk. The
store describes itself without the database, and the server can serve a file by
listing its folder. The cost is that user-supplied names become paths:
traversal, reserved names, case-insensitive filesystems, length limits and
Unicode normalization all need handling, and the name is then recorded twice if
it's also in the database.

**Details that hold for any of them:**

- **Two levels of folder**, by the name's first two hex characters, so no
  folder holds more than a 256th of the files.
- **No file extension** (for A and B). The scanner walks the whole collection
  and takes a file for audio by its extension alone (`get_audio_files`,
  `scanner/classify.rs`), and it doesn't skip `.radiocrate`. An uploaded
  `demo.flac` stored under its extension would be scanned into the library as a
  track. The scanner should skip the database directory regardless; with no
  extension the store is safe even if that's forgotten. (This is the strongest
  point against D.)
- **Written beside, then renamed in.** An upload streams to
  `<db-dir>/files/.tmp/<uuid>`, is flushed, and is renamed to its final name,
  so a half-written file never has a real name.
- **The thumbnails folder is disposable.** Deleting `<db-dir>/thumbnails`
  must always be safe, and it shouldn't need backing up. `files` does: it and
  the database have to be backed up together.

**Lean: B**, with the hash recorded. The app's tables are keyed by UUID
everywhere, deletion stays one-to-one, and nothing here needs deduplication
yet. A is the one to pick instead if importing embedded cover art is close:
moving from B to A later means renaming every file.

---

## 5. The reference: what the column holds

**Text.** A `VARCHAR` holding the file's name in the store (the hash, or the
id). The simplest thing that works. The DML API already carries values as text.
The column is indistinguishable from any other text column, so it needs a
marker (§6), and nothing stops any text being written into it.

**A link.** A `UUID` holding the primary key of a record in a table about
files (§7), declared in `metadata.relationship` as every other link is. The
file field is then a *scalar link* with a different face. Everything that
follows links follows it for free: Querydown paths (`$cover.name`,
`cover.width:<500`), the delete planner, the Data structure page.

**A struct.** `STRUCT(id UUID, name VARCHAR, mime VARCHAR, size BIGINT)`: the
reference and its metadata in the row. A cell is self-describing wherever it
ends up, which is attractive for query results (§11.1). But the record editor
and the DML API deal in text values, a struct can't be a key or sit under a
unique constraint, Querydown has no way to reach inside one that I know of, and
renaming a file means rewriting the struct in every row that has it.

Two that don't work:

- **A named type** (`CREATE TYPE file AS VARCHAR`), which would have made the
  type its own marker. DuckDB erases the alias: the catalog reports the column
  as `VARCHAR` (probed, §15).
- **`BLOB`** holding the 32 hash bytes, as `file.hash` does. Compact, but
  every path that shows or writes the value would need a hex form anyway.

**Lean: a link.**

---

## 6. The marker: telling a file field from another column

Introspection (`introspection/resources/duckdb.sql`, and its copy in
`query/schema.ts`) has to say which columns are file fields, so the record
editor builds the right field and the Data structure page draws the right icon.

| | Where it lives | Survives a rename in the app | Survives a rename from a DuckDB client | New machinery |
| --- | --- | --- | --- | --- |
| **A marker table** `metadata.file_field (schema_name, table_name, column_name)` | the app's metadata | yes, once `ddl` carries it | no | a table, a `ddl` operation, a carry on rename and drop, an introspection join |
| **The link itself**: a `metadata.relationship` row whose target is the files table | the app's metadata | yes, already | no | none |
| **A column comment** (`COMMENT ON COLUMN … IS 'radiocrate:file'`) | DuckDB's catalog | only if `ddl.rs`'s `rebuild` learns to carry comments | yes | the rebuild carry, an introspection column |
| **The type's shape**: any column of exactly the §5 struct type | DuckDB's catalog | yes | yes | none, but it forces the struct |
| **A name convention** (`*_file`) | nowhere | — | — | rejected: migration 0019 removed the last name convention on purpose |
| **A value prefix** (`rcfile:9c41…`) | each value | — | — | rejected as the marker: an empty column says nothing. Could still help in results (§11.1) |

The marker table and the link are the same idea, and the app already has it:
a link is a row saying "this column means more than its type says". A file
field declared as a link reuses the row, the introspection (`links` already
comes out of the same SQL), `SchemaColumn.link` on the frontend, and `ddl`'s
existing handling of renames and drops. It needs no new `DdlOperation` at all:
`addColumn` with a `link` already "takes the type of the key it holds".

The column comment is the only marker a rename made from a DuckDB client
doesn't break. But `metadata.relationship` has the same weakness today and it's
been accepted there, and a comment is a second, different place for the app to
keep what it knows about a column.

**Lean: the link itself.** A column is a file field when it links to the files
table. It follows that a user can turn an existing `UUID` column into a file
field, or back, with the Data structure page's existing "links to" control.

---

## 7. The metadata: should DuckDB know about each file?

What there is to know about a file: the name it was uploaded with, its media
type, its size, an image's width and height, its hash, when it arrived.

| | What it gives | What it costs |
| --- | --- | --- |
| **Nothing stored.** The store holds bytes only. | No table, nothing to keep in step. | The original name is lost: a download would be named from the field (`cover.jpg`). The type has to come from an extension kept on the stored name, which brings back the scanner hazard of §4, or be sniffed on every request. |
| **A sidecar** beside each file (`3fa9….json`). | The store describes itself. Serving needs no database. | Invisible to queries. A second format to version. |
| **Inside the row**, as the §5 struct. | No join. | §5's costs. |
| **A table**, one record per file. | Queryable in Querydown. Somewhere for the reference to link to. Cleanup becomes a query. Image dimensions known before an image loads. | A migration, an entry in `LOCKED_TABLES`, a write on every upload, and a record the user can see and edit. |

**Lean: a table.** Yes, store metadata in DuckDB. The name and the media type
need a home, and once the table exists it carries the reference, the marker and
the lifecycle:

```sql
create table attachment (
  id uuid primary key default uuid(),
  name text not null,          -- as uploaded: "front.jpg"
  mime text not null,          -- as worked out at upload (§9.2)
  size bigint not null,        -- bytes
  width integer,               -- an image's pixels, else null
  height integer,
  hash blob not null,          -- BLAKE3 of the content
  added timestamp not null default now()   -- UTC, as every timestamp is
);
```

What that buys in Querydown, with no further work:

```qd
#album cover:@null                    // albums with no cover
#album $title $cover.name $cover.size
#album cover.width:<500               // covers worth replacing
#attachment mime:pdf \\size \d        // every PDF, largest first
```

Things to decide about the table itself:

- **Its name.** `file` is taken by audio files. `attachment` is used here;
  `upload`, `document` and `stored_file` are the others I considered.
- **Its schema.** In `main`, everything that follows links works with it
  today, and Querydown names it `#attachment`. But `main` is where the user
  makes tables now, so the migration could meet an `attachment` of theirs. In
  `app` it can't collide and reads `#/app/attachment`, but I haven't checked
  that a link from `main` into `app` behaves everywhere a link within `main`
  does (the record editor's embedded records and picker "stay main-only").
- **What the user may edit.** The table is locked against DDL like the app's
  others, but its records are editable like any others. Renaming a file by
  editing `name` is useful. An edited `mime` is harmless as long as serving
  goes by an allowlist (§9.2). `size` and `hash` could be wrong after an edit;
  they're informational, since `Content-Length` comes from the disk.
- **One record per upload, or per distinct content?** Per upload, with B.
  With A, one record per hash makes two records with different names share one
  name; one record per upload over hash-named files gives names back, at the
  price of two levels of cleanup.

---

## 8. Three packages

The choices above come in sets. These three are the coherent ones.

| | 1. Bare reference | 2. Attachment records | 3. Self-describing struct |
| --- | --- | --- | --- |
| Column holds | `VARCHAR`: the store name | `UUID`: a link to `attachment` | `STRUCT(id, name, mime, size)` |
| Marker | `metadata.file_field` row | the link | the type's shape |
| Metadata | none (or a sidecar) | the `attachment` record | in the row |
| File named by | content hash, with its extension | the record's id | an id |
| New tables | `metadata.file_field` | `attachment` | none |
| New `ddl` operations | yes: make, mark, unmark; carry on rename and drop | none | none, but `addColumn` needs the type |
| Original name on download | lost | kept | kept |
| File metadata in Querydown | none | all of it, by path | none, unless Querydown learns structs |
| Thumbnail URL from a cell's value alone | yes | yes | yes, after unpacking |
| Record editor and DML | text, as today | a UUID, as any link | struct values are new ground |
| A file nothing points at | found only by reading every marked column | an `attachment` nothing links to: a query | found only by reading every marked column |
| Delete a record, and its file? | needs its own plan | the delete planner's "orphans" choice, as for any link | needs its own plan |
| If the marker is lost (a rename from a DuckDB client) | the files look unreferenced | the field shows as a plain UUID; the records and files are untouched | can't be lost |

**Lean: package 2.** It adds the least that's new, since a file field becomes
a link the app draws differently. It answers the metadata question, and it
makes the dangerous part of the lifecycle safe: a file exists because its
record does, so finding garbage never depends on the markers being right
(§10).

Package 1 is the right one only if we want the smallest possible first step
and accept that downloads lose their names. Package 3's single advantage, a
cell that describes itself, is also available to package 2 more cheaply
(§11.1).

The rest of the spec assumes package 2 and notes where another would differ.

---

## 9. The HTTP API

Files are bytes, so they get their own routes beside `/api/tracks/{id}/stream`
rather than RPC methods:

| Route | Does |
| --- | --- |
| `POST /api/attachments?name=…` | stores the request body as a new file, answers its record |
| `GET /api/attachments/{id}/content` | the file as uploaded |
| `GET /api/attachments/{id}/thumbnail?size=…` | an AVIF that fits a `size` × `size` box |

(Under package 1, `{id}` is the store name, and upload answers
`{ ref, mime, size }`.)

### 9.1 Upload

The body is the file itself, not `multipart/form-data`: the browser sends a
`File` as a `fetch` or XHR body directly, the name travels in the query string
and the browser's idea of the type in `Content-Type`. Multipart would need
axum's `multipart` feature, a `backend/Cargo.toml` change, for nothing gained.

The handler streams the body to the temporary file, hashing and counting as it
goes, so a large file never sits in memory. Then it renames the file in,
inserts the `attachment` record through `AppState::write` (naming its columns,
as every insert into an app table must), and answers the record as JSON.

- **Size limit.** The RPC route's 64 MB limit doesn't suit: a scanned booklet
  can be larger. The route needs its own, counted while streaming, answered
  with `413`. A flag (`--max-upload-size`, default perhaps 1 GiB) or no limit
  at all, since there's one user. Note that a deployment behind Cloudflare has
  a limit of its own. I believe it's 100 MB per request on the plans below
  Enterprise, which should be confirmed. Getting past it means chunked uploads,
  which the first pass shouldn't attempt.
- **Progress.** `fetch` reports no upload progress; `XMLHttpRequest` does. The
  upload goes through `AppEnv` either way, so store tests fake it.
- **When the upload happens** is a real choice:

  | | Upload when the file is chosen | Upload on Save |
  | --- | --- | --- |
  | The form's state holds | an id, plain data | a `File` object until Save |
  | Save | stays one fast `dml` request | waits on the upload first |
  | Preview before saving | the real thumbnail | a local object URL (images the browser can draw) |
  | A form discarded after choosing | leaves a record nothing links to | leaves nothing |
  | Bulk edit of N records | one upload, N links | the same |

  I lean to **uploading when the file is chosen**: the progress bar appears
  where the user acted, and the leftovers are exactly the unreferenced records
  that §10 has to handle anyway.

### 9.2 Fetching a file: media types, sizes, headers

**Where the media type comes from.** Worked out once, at upload, and stored:

1. The first bytes, for the types that matter to us: JPEG, PNG, GIF, WebP,
   AVIF, BMP, TIFF, PDF. A match is authoritative, and it's what decides
   whether a thumbnail can be made. This is a short table of signatures; it
   doesn't need a crate.
2. Otherwise the type the browser sent, if it's well formed.
3. Otherwise a guess from the name's extension.
4. Otherwise `application/octet-stream`.

The alternatives are to trust the browser's type alone (wrong often enough for
a renamed file to break thumbnails) or to sniff on every request (needless
work, and the same answer each time).

**What the response says:**

| Header | Value | Why |
| --- | --- | --- |
| `Content-Type` | the stored type if it's on the inline allowlist, else `application/octet-stream` | see below |
| `X-Content-Type-Options` | `nosniff` | the browser mustn't second-guess it |
| `Content-Disposition` | `inline` or `attachment`, with `filename*=UTF-8''…` from the record's `name` | the download's name |
| `Content-Length` | from the file on disk | never from the `size` column, which a user can edit |
| `Accept-Ranges` | `bytes`, with `206` and `416` handled | a PDF viewer or a video seeks; `ServeFile`, which already serves untranscoded audio, does this |
| `Last-Modified` / `ETag` | the file's | a cheap `304` |
| `Cache-Control` | `private, no-cache` | the bytes never change, but the name can, so revalidate. `private` keeps a proxy from storing it |

**The inline allowlist is a security matter.** These files are served from
the app's own origin. An uploaded HTML or SVG file shown inline would run
script as the app. So only types that can't carry script are served inline
under their own type: raster images, PDF, audio, video and plain text.
Everything else is sent as `application/octet-stream` with `attachment`,
whatever its record claims. `?download=1` forces `attachment` for any type,
which is what the Download button uses. SVG is download-only in the first pass.

**Errors:** `404` when there's no such record, or its file is gone from disk
(logged with the path, as a missing track is).

**The database lock.** Looking up a record takes the connection, which a
running query or a checkpoint can hold for a while (see the note in
`stream.rs`). That's acceptable here, since fetching a whole file is a
deliberate act. It's *not* acceptable for thumbnails, below.

### 9.3 Thumbnails

`GET /api/attachments/{id}/thumbnail?size=128`

- **Fit.** The image is scaled, keeping its proportions, so that neither side
  exceeds `size`. No cropping and no padding: a 1000 × 500 image at `size=128`
  is 128 × 64. An image already inside the box is never enlarged; it's sent at
  its own size, re-encoded.
- **Which sizes.** Two ways to take the parameter:

  | | Any size | A ladder |
  | --- | --- | --- |
  | Accepts | any integer up to a cap | 32, 64, 128, 256, 512, 1024, 2048 |
  | Files cached per image | unbounded | at most seven |
  | The client | asks for what it needs | rounds up, and scales down in the browser |

  I lean to **the ladder**, with any other value refused (`400`) rather than
  rounded, so that one thumbnail has one URL. Every client would otherwise ask
  for a slightly different size (a 48 px box is 48, 72, 96 or 144 device
  pixels), and each would be encoded and stored.
- **The cache.** `<db-dir>/thumbnails/v1/3f/3fa9…/128.avif`. `v1` is the
  encoder settings' version: change them, bump it, and the old folder is
  garbage. A cached file is written beside and renamed in, like an upload.
- **No database on the hot path.** A page of results asks for dozens of
  thumbnails at once, possibly while a query holds the connection. So the path
  of a cached thumbnail must follow from the URL alone, which naming files by
  id (or hash) gives. The database is read only on a miss, to learn the file's
  type, and with B not even then: the original's path follows from the id too,
  and the first bytes say what it is.
- **Headers.** `Content-Type: image/avif`, `Content-Length`, and
  `Cache-Control: private, max-age=31536000, immutable`: the bytes behind an
  id never change, so the browser never needs to ask twice.
- **Errors.** `404` no such file. `400` a size off the ladder. `415` a file
  no thumbnail can be made of, which the client shows as a file-type icon.
  `415` rather than `404` so the answer can change when PDF first pages or
  other types are added, with no change to the client. A file that fails to
  decode is remembered (an empty `128.failed` beside where the thumbnail would
  be) so a corrupt image isn't decoded again on every request.
- **Concurrency.** Encoding runs on blocking threads behind a semaphore (the
  core count less one, at least one). Two requests for the same thumbnail wait
  on one encode rather than doing it twice.

### 9.4 Making an AVIF

This needs new dependencies, which the backend doesn't have today: an image
decoder and resizer (the `image` crate, trimmed to the formats in §9.2) and an
AV1 encoder (`ravif`, which wraps `rav1e`, in pure Rust).

- **It's a `backend/Cargo.toml` change**, so the build is Sean's to run, and
  the module should be prototyped in a scratch crate first. `rav1e` is a large
  crate: compile time and binary size both go up, and it has to cross-compile
  for the Raspberry Pi (`armv7`) target.
- **Speed is the open risk.** "Generated on the fly" means the first view of a
  page of covers waits on that many encodes. `rav1e` is fast with its assembly
  on x86-64 and, as far as I know, has none for 32-bit ARM. This must be
  measured on the Pi before the design is trusted: one 128 px and one 1024 px
  encode, at the fastest speed setting. If it's too slow, the options, in the
  order I'd try them: make small sizes from the nearest larger cached one
  rather than from the original; warm the common sizes when a file is
  uploaded; encode with a C library instead (libaom or SVT-AV1), which is
  harder to cross-compile.
- **What it can read.** JPEG, PNG, GIF, WebP, BMP and TIFF decode in pure
  Rust. An AVIF or HEIC *upload* doesn't (AV1 decoding needs a native library),
  so those get no thumbnail at first, though the lightbox can still show an
  AVIF original.
- **Rules for the picture.** Apply the EXIF orientation, then drop all
  metadata. Keep transparency. Take an animation's first frame. 8-bit output.
  Colour profiles are ignored at first, so a wide-gamut photo will be slightly
  off.
- **Limits.** A cap on decoded dimensions and memory, so a small file that
  expands to a gigapixel image is refused rather than decoded.

---

## 10. Lifecycle: files nothing points at

Files and records can come apart in several ways: a field's file is replaced
or removed, a record is deleted, a column or table is dropped, an upload is
abandoned in a form that's closed, a DuckDB client changes rows behind the
app's back, or a backup restores a database older than its files.

Under package 2 there are two kinds of leftover, and they're very different in
risk:

| | A file on disk with no `attachment` record | An `attachment` record nothing links to |
| --- | --- | --- |
| How it happens | a crash between writing and inserting; a record deleted from a DuckDB client | a file replaced or removed; a form discarded; a column dropped |
| Is it surely garbage? | yes, by definition: the record *is* the file's existence | not surely: a column can hold attachment ids without a declared link |
| Finding it | list the folder, subtract the ids | follow `metadata.relationship` into `attachment`, as the delete planner does |
| What to do | sweep it | show it; delete on the user's say-so |

**The rule:** an `attachment` record owns its file. Deleting the record
deletes the file and its thumbnails, always, with no checkbox. `dml` does it
the way `audio_removal.rs` deletes audio: the file is moved aside before the
commit, restored if the commit fails, and removed after it.

**The sweep** removes files with no record: at startup, skipping anything
newer than an hour (an upload in flight). To be safe against a restored
backup, it should move what it finds to `<db-dir>/files/.trash` and delete from
there after a month, or in the first pass only log what it would remove.

**Unlinked records** are left alone in the first pass. The delete planner
already offers, for any link, to delete "a target nothing refers to through
that link any more"; for a link into `attachment` that choice should default to
on. Replacing or removing a field's file could plan the same thing at Save.
Beyond that, the user can see every unlinked attachment with a query, and a
"Clean up unused files" action can come later.

**Under package 1** there is only one kind of leftover, and finding it means
reading every marked column of every table and trusting that the markers are
complete. A marker lost to a rename would make every file in that column look
like garbage. That's the main reason I lean away from it.

---

## 11. Thumbnails in query results

The use case: a query of albums showing each album's cover, or a query of
tracks showing the cover of each track's album.

```qd
#album $cover $title $year
#track $album.cover $title $album.title
```

Results are painted to a canvas (`grid/canvasGrid.ts`). Every row has the same
height, worked out once per result from the columns' annotations, and only the
visible rows are drawn. The record editor's embedded records use the same
column layout in DOM. Both need this.

### 11.1 From a cell to a thumbnail URL

The cell holds a reference. The grid needs to know that it does, and how to
turn it into `/api/attachments/{id}/thumbnail?size=…`.

**A. Lineage.** `track-lineage` already traces each output column back to the
table columns it comes from; that's how the grid knows a row is a track. A
column that traces to a file field (or to `attachment.id`) is an image column.
Nothing for the user to write, and it works through joins. But lineage arrives
*after* the rows are painted, so the rows would first draw at text height and
then jump taller. It also can't say how big the user wants the picture.

**B. An annotation.** The user says so: the column's annotation declares it
an image and gives its size (§11.2). The grid takes the cell's text as the id
and builds the URL. Layout is known the moment the query compiles, no lineage
is needed, and it works for any expression that yields an id, including a list
of them (`$#album.cover%list` on an artist: a strip of covers). A value that
isn't an attachment id gets a `404` and a placeholder.

**C. A self-describing value.** The grid recognizes a file reference by the
cell itself: the struct of package 3, or a value prefix. It survives anything
the query does to the column, but it forces the storage choice, and it still
can't carry a size.

**D. By the record's key.** The URL names the record and field, not the file:
`/api/records/album/{id}/cover/thumbnail`. The grid already finds the key
columns of the tables a row identifies. The cell needn't hold a reference at
all, but every thumbnail request then reads the database, which §9.3 rules
out, and a URL that names a record can't be cached forever.

**E. Building the URL in SQL**, with a function in the query. It puts the
API's shape into saved queries. Rejected.

**Lean: B, with the cell's value as the key.** The annotation is needed
anyway, for the size. A can be added on top later as a *default*: a column
that traces to a file field and has no annotation is shown as a small image
without being asked. This is where package 2 gets what package 3 offered: the
annotation makes the cell an image, and the id in it is all the URL needs.

### 11.2 What the user writes

RadioCrate reads these keys from a column's `@{…}` today: `width`, `align`,
`color`, `size` (the text size), `truncate`, `prefix`, `suffix`, `hide`, and
`formatter`, an object whose `type` chooses how a value is shown (`number`,
`duration`, `timestamp`, `relativeTime`).

| | A formatter type | A key of its own |
| --- | --- | --- |
| Short form | `$cover @{formatter:{type:image size:48}}` | `$cover @{image:48}` |
| With options | `@{formatter:{type:image size:48 fit:cover place:left}}` | `@{image:{size:48 fit:cover place:left}}` |
| Fits what's there | `formatter` is already "how this value is drawn, chosen by type" | a new top-level key; `size` can't be reused at the top level, where it means text size |
| To type | long, though the editor completes it from `ANNOTATION_SCHEMA` | short |

I lean to **the formatter**, since it's the slot that already means this, and
a column can only be drawn one way. The short form is a fair argument for the
other, for something typed this often.

The options, either way:

- **`size`**: the side of the box, in CSS pixels. Required. It decides the
  row's height.
- **`fit`**: `contain` (the default: the whole picture, centred in the box) or
  `cover` (fills the box, cropping the overflow). Cropping is done in the
  browser. The API only ever fits (§9.3), which is nearly the same thing for
  covers, which are close to square.
- **`place`**: where the picture sits in the row (§11.3).
- **`shape`**, perhaps: `square` or `circle`, for artist pictures.

Whichever spelling wins has to be added to `ANNOTATION_SCHEMA`, or the editor
never offers it.

### 11.3 Layout

The grid lays columns out left to right and wraps them onto more lines when
they don't fit; a row is as tall as its lines. A picture breaks the assumption
that a column is one line of text.

**A. In the flow.** The picture is a cell like any other, as wide and as tall
as its box, and its line grows to hold it. Simple, and right for an icon-sized
picture or a result that is *only* pictures. For the classic layout it's
wrong: a 48 px cover makes its whole line 48 px tall, with one line of text
floating beside it and the other columns wrapped underneath.

**B. A slot beside the row.** The picture is taken out of the flow and placed
at the row's left (or right) edge, spanning the row's full height. The other
columns flow in the width that's left, over as many lines as they need:

```
┌──────┐  Kind of Blue                              1959
│ cover│  Miles Davis                        5 tracks · 45:44
└──────┘
```

The row is as tall as the taller of the picture and the text. In
`computeFieldLayout`'s terms: picture columns leave `cols`, and `avail` shrinks
by their widths and gaps. Several pictures sit side by side in the slot. Every
row is still the same height, so the grid's windowing is untouched.

**C. A tile view.** The whole result is drawn as a wall of cards, picture
above and text below, chosen by a *query-level* annotation
(`\\\{view:tiles size:160}`). This is the album-wall view, and a much larger
piece of work: a second renderer, with its own selection, drag and keyboard
behaviour. It's where this probably ends up, but not where it starts.

**Lean: B as the default, A on request** (`place:inline`), C later. Whether
`place` should default to `left`, or to the side nearest the column's position
in the query, is open.

A row with no picture (a `NULL`, a file that isn't an image, a failed load)
keeps the box, empty or with a file-type icon, so the text in every row lines
up.

### 11.4 Resolution

The user writes CSS pixels. The grid asks for `size × devicePixelRatio`,
rounded up to the ladder: a 48 px box asks for 64 on an ordinary screen and
128 on a double-density one. The user never thinks about resolution, and there's no
annotation for it.

With `fit:cover`, an image far from square wants more pixels than the box to
fill it sharply. Asking one step up the ladder covers ordinary cases. A
server-side `crop` parameter is the fuller answer, if it's ever needed.

### 11.5 Loading pictures into a canvas

The DOM would do this for free; the canvas has to do it itself. A small
framework-free loader beside the grid:

- **A cache** from URL to decoded bitmap (`createImageBitmap`, which decodes
  off the main thread), bounded and least-recently-used. A 128 px bitmap is
  about 64 KB, so several hundred is fine.
- **Only what's visible**, plus about a screen ahead. Nothing is requested
  while a fling is moving fast; loading starts when the scroll settles.
- **A few at a time.** Without TLS the server speaks HTTP/1.1, where a browser
  opens six connections per host, and the event stream and the audio stream
  each hold one. Thirty thumbnail requests at once could hold up a play
  request. The loader keeps to three or four in flight.
- **A redraw when one arrives** (`requestDraw`), with an empty box until then.
- **Injected**, so the component harness serves canned pictures and a story
  can wait for them before its snapshot.

The browser's HTTP cache does the rest, since the URLs are immutable. The
service worker doesn't see `/api`, so thumbnails aren't available offline.

### 11.6 What's left open here

- Whether a file-field column with no annotation shows the raw id, as a link
  column does today, or defaults to a small picture by lineage (§11.1 A).
- Whether a field can carry a default size ("covers are 48 px in results"),
  beside the display and sorting `metadata.field` already holds, so that each
  query needn't say it.
- Clicking a picture in results: nothing, the lightbox, or the row's usual
  click. I'd leave it as the row's click at first.

---

## 12. What changes where

For package 2. The rules are the repo's own (`CLAUDE.md`).

**Backend**

- Migration 0025: `create table attachment`. `LOCKED_TABLES` gains the table
  and its columns, then `cargo xtask gen-api`. `TABLE_TOPICS` in `dml.rs` needs
  its entry (no topic: attachments are data, not setup).
- A new module for the three routes, the store and the thumbnail cache.
  `router` in `server.rs` gains them, the upload route with its own body limit.
- `dml`: deleting `attachment` records removes their files, after the pattern
  of `audio_removal.rs`.
- The scanner skips the database directory.
- No change to `ddl.rs` or `DdlOperation`: a file field is `addColumn` with a
  `link`. No change to `metadata.field` either: the field is a column, so its
  `FieldRef` is `columnName`.
- New dependencies for §9.4, and only for the thumbnail phase. Upload and
  download need none: streaming, hashing and `ServeFile` are all here already.

**Frontend**

- `ENTITY_NAMES`: attachment, attachments.
- `query/recordForm.ts`: the `file` field kind, built where a scalar link's
  target is the attachment table. `components/record/`: its value component,
  and the lightbox (a portal).
- `SchemaDialogs.tsx` and `query/ddl.ts`: File among what a new column can be.
  `FieldNodes.tsx`: its icon.
- `AppEnv`: the upload. The icon-only buttons (View, Download, Remove) are
  `IconButton`s with their tooltips.
- Later, for §11: `query/columns.ts` and `ANNOTATION_SCHEMA`,
  `query/fieldLayout.ts`, `grid/canvasGrid.ts`, `EmbeddedRecord.tsx`.

**Tests**

- `cargo test -p backend`: upload, ranges and headers, the allowlist, the
  thumbnail sizes and cache, deletion, the sweep.
- Harness stories and snapshots for each state of the field (§2.2) and for the
  lightbox, over a stubbed backend.
- One E2E journey, since the backend's answer is the thing under test: make a
  file field, upload an image, reload, see the thumbnail, download the same
  bytes. The sample library needs a small image and a PDF.

---

## 13. Phases, tentatively

1. **The store.** Migration, upload, fetch, delete-with-record, scanner skip.
   Backend only, no new dependencies, so cargo stays runnable throughout.
2. **Thumbnails.** The dependencies (Sean builds), the endpoint, the cache.
   Ends with the timings on the Pi, which decide whether §9.4's fallbacks are
   needed.
3. **The field.** Data structure page, record editor, lightbox, download.
   The end of the first pass as the brief describes it.
4. **Results.** The annotation, the slot layout, the canvas loader, embedded
   records.
5. **Cleanup.** The orphan default in the delete planner, the sweep's trash,
   a way to clear unlinked attachments.

Phases 1 and 3 alone give a working file field with file-type icons where the
thumbnails would be, if phase 2 has to wait on a build.

---

## 14. Questions for Sean

1. **Package 2?** Is a visible, queryable `attachment` table what you want, or
   would you rather files stayed out of the schema (package 1)?
2. **The table's name and schema** (§7): `attachment` in `main`, or in `app`?
3. **Hash or id on disk** (§4): is importing embedded cover art close enough
   that deduplication should be built in from the start?
4. **The size parameter** (§9.3): a ladder with other sizes refused, or any
   size?
5. **Upload when chosen, or on Save** (§9.1)?
6. **The annotation's spelling** (§11.2): `formatter:{type:image size:48}` or
   `image:48`?
7. **The default placement** of a picture in a row (§11.3), and whether a
   file-field column with no annotation should show a picture at all (§11.6).
8. **An upload limit** (§9.1): a flag with a default, or none?
9. **Is AVIF fixed even if the Pi is slow at it** (§9.4), or is it worth
   measuring before committing to "on the fly"?

---

## 15. What was checked, and what wasn't

**Checked**, against the code and with the DuckDB 2.0.0 CLI (the version the
backend bundles):

- `CREATE TYPE file AS VARCHAR` is erased: `information_schema.columns`,
  `duckdb_columns()` and `typeof` all report `VARCHAR`. A named type can't be a
  marker. A struct type is reported spelled out in full.
- A column comment survives `ALTER TABLE … RENAME COLUMN`, is not copied by
  `CREATE TABLE … AS`, and `ddl.rs`'s `rebuild` doesn't carry one.
- The scanner (`get_audio_files`) recurses into every folder, hidden ones
  included, and goes by extension alone.
- `addColumn` with a `link` takes the key's type, so package 2 needs no new
  `ddl` operation. A locked table takes a new nullable column.
- Introspection's column objects already carry keys Querydown's deserializer
  ignores, and links come out of the same SQL.
- `blake3`, `uuid` and tower-http's `ServeFile` are already dependencies of the
  backend. Nothing that decodes or encodes an image is.
- The grid's row height is one number per result, from the columns'
  annotations (`relayout`), and lineage arrives after the first paint.

**Not checked:**

- How fast `rav1e` encodes on the Raspberry Pi, or how much it adds to the
  build and the binary.
- Whether a link from a `main` table into the `app` schema works in every
  place a link within `main` does.
- Whether Querydown can read a struct's fields. I assumed not.
- Cloudflare's request-size limit, which I've stated from memory.
- How the record editor's scalar-link code takes to a target table the form
  should never embed or pick from.
- Browser behaviour for an inline PDF on a phone, which is why §2.3 opens a
  tab instead of embedding one.
